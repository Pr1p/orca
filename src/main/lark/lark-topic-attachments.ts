// Feishu/Lark topic-history attachment resolution, context assembly, and bounded merge_forward expansion.
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { askerImageLimits } from '../external-conversations/connector-asker-images'
import {
  formatInboundPromptWithAttachments,
  MAX_INBOUND_ATTACHMENTS,
  resolveInboundAttachments,
  type InboundAttachmentItem
} from '../external-conversations/connector-inbound-attachments'
import { localSenderRole } from '../local-connectors/admission'
import {
  canIncludeLarkContextAttachments,
  downloadLarkMessageResource,
  listLarkMessageAttachments,
  type LarkAttachmentSource
} from './lark-attachments'
import { downloadForwardResource, renderMergeForwardItems } from './lark-merge-forward'
import { clipTopicText, TOPIC_HISTORY_MAX_MESSAGE_CHARS } from './lark-message-text'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'

export const TOPIC_HISTORY_ATTACHMENTS_TIMEOUT_MS = 10_000
export const MAX_TOPIC_MERGE_FORWARD_EXPANSIONS = 5
const FORWARD_TRUNCATED_MARKER = '\n... [forwarded content truncated]'
const SKIPPED_TOPIC_ATTACHMENTS_NOTE =
  'Skipped attachments from earlier topic messages (only attachments from allowed senders are included).'

export type LarkTopicAttachmentRef = { itemIndex: number; source: LarkAttachmentSource }

export type PreparedTopicHistoryEntry = {
  msg: LarkListedMessage
  text: string
  plainText?: string
  attachments: InboundAttachmentItem[]
}

function pickTopicMergeForwardIndices(
  messages: readonly LarkListedMessage[],
  hasPinnedRoot: boolean
): Set<number> {
  const forwardIndices = messages.flatMap((m, i) => (m.msgType === 'merge_forward' ? [i] : []))
  if (forwardIndices.length <= MAX_TOPIC_MERGE_FORWARD_EXPANSIONS) {
    return new Set(forwardIndices)
  }
  const picked = new Set<number>(hasPinnedRoot && forwardIndices[0] === 0 ? [0] : [])
  for (const idx of forwardIndices.toReversed()) {
    if (picked.size >= MAX_TOPIC_MERGE_FORWARD_EXPANSIONS) {
      break
    }
    picked.add(idx)
  }
  return picked
}

/** Best-effort bounded expansion of merge_forward entries inside a topic history slice. */
export async function fetchTopicMergeForwards(params: {
  client: LarkRestClient
  messages: readonly LarkListedMessage[]
  chatId: string
  hasPinnedRoot: boolean
  deadlineAt: number
}): Promise<Map<number, LarkListedMessage[]>> {
  const { client, messages, chatId, hasPinnedRoot, deadlineAt } = params
  const indices = pickTopicMergeForwardIndices(messages, hasPinnedRoot)
  const expanded = new Map<number, LarkListedMessage[]>()
  await Promise.all(
    [...indices].map(async (idx) => {
      const remainingMs = deadlineAt - Date.now()
      if (remainingMs <= 0) {
        return
      }
      const msg = messages[idx]!
      const fetched = await client
        .getMessage(msg.messageId, { maxRateLimitRetries: 0, timeoutMs: remainingMs })
        .catch(() => null)
      const container = fetched?.find((m) => m.messageId === msg.messageId) ?? fetched?.[0]
      if (!fetched?.length || !container || container.deleted) {
        return
      }
      if (!container.chatId || container.chatId === chatId) {
        expanded.set(idx, fetched)
      }
    })
  )
  return expanded
}

function buildEntryContent(
  client: LarkRestClient,
  entry: PreparedTopicHistoryEntry,
  forwardItems: readonly LarkListedMessage[] | undefined,
  resolveSenderName: (msg: LarkListedMessage) => string | undefined
): { text: string; sources: LarkAttachmentSource[] } {
  const { msg } = entry
  if (forwardItems) {
    const rendered = renderMergeForwardItems(forwardItems, msg.messageId, resolveSenderName)
    return {
      text: clipTopicText(rendered.text, TOPIC_HISTORY_MAX_MESSAGE_CHARS, FORWARD_TRUNCATED_MARKER),
      sources: rendered.selected.flatMap((child) =>
        listLarkMessageAttachments(child.msgType, child.bodyContent ?? '')
          .filter((item) => item.kind !== 'unsupported')
          .map((item) => ({
            item,
            download: (it, opts) =>
              downloadForwardResource(client, child.messageId, msg.messageId, it, {
                ...opts,
                maxRateLimitRetries: 0
              })
          }))
      )
    }
  }
  return {
    text: entry.text,
    sources: entry.attachments
      .filter((item) => item.kind !== 'unsupported')
      .map((item) => ({
        item,
        download: (it, opts) =>
          downloadLarkMessageResource(client, msg.messageId, it, {
            ...opts,
            maxRateLimitRetries: 0
          })
      }))
  }
}

/** Assembles topic context items and admission-checked attachment refs from selected messages. */
export function buildTopicContextItems(params: {
  client: LarkRestClient
  routed: LarkRoutedMessage
  selected: readonly PreparedTopicHistoryEntry[]
  expandedForwards: ReadonlyMap<number, readonly LarkListedMessage[]>
  names: ReadonlyMap<string, string>
  leadMore: boolean
  rootMore: boolean
  hasPinnedRoot: boolean
  resolveLocalBotName?: (appId: string) => string | undefined
}) {
  const { client, routed, selected, expandedForwards, names, leadMore, rootMore, hasPinnedRoot } =
    params
  const { app, bot } = routed
  const resolveSenderName = (msg: LarkListedMessage): string | undefined =>
    !msg.senderId
      ? undefined
      : msg.senderType !== 'user'
        ? (params.resolveLocalBotName?.(msg.senderId) ?? names.get(msg.senderId))
        : names.get(msg.senderId)

  const items: ConnectorContextItem[] = leadMore ? [{ kind: 'more' }] : []
  const plainTexts = new Map<number, string>()
  const attachments: LarkTopicAttachmentRef[] = []
  let pinnedRootItemIndex: number | undefined
  let skippedDisallowedAttachments = false

  selected.forEach((entry, idx) => {
    const { msg } = entry
    const { text, sources } = buildEntryContent(
      client,
      entry,
      expandedForwards.get(idx),
      resolveSenderName
    )
    const itemIndex = items.length
    if (hasPinnedRoot && idx === 0) {
      pinnedRootItemIndex = itemIndex
    }
    if (entry.plainText) {
      plainTexts.set(itemIndex, entry.plainText)
    }
    if (sources.length > 0) {
      if (canIncludeLarkContextAttachments(msg, routed)) {
        sources.forEach((source) => attachments.push({ itemIndex, source }))
      } else {
        skippedDisallowedAttachments = true
      }
    }
    const id = msg.senderId ?? ''
    if (msg.senderType !== 'user') {
      const botName = id ? (params.resolveLocalBotName?.(id) ?? names.get(id)) : undefined
      items.push({ kind: 'bot', ...(botName && botName !== id ? { name: botName } : {}), text })
    } else {
      const role = id ? localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, id) : null
      const name = id ? (names.get(id) ?? id) : undefined
      items.push({
        kind: role ? 'earlier' : 'no_access',
        userId: id || 'unknown',
        ...(name ? { name } : {}),
        text
      })
    }
    if (rootMore && idx === 0) {
      items.push({ kind: 'more' })
    }
  })
  return { items, plainTexts, attachments, pinnedRootItemIndex, skippedDisallowedAttachments }
}

/** Selects up to `maxAttachments` topic refs, prioritizing the pinned topic root then newest messages. */
export function selectTopicAttachmentRefs(
  refs: readonly LarkTopicAttachmentRef[],
  maxAttachments: number,
  pinnedRootItemIndex?: number
): { selected: LarkTopicAttachmentRef[]; capped: boolean } {
  if (maxAttachments <= 0 || refs.length <= maxAttachments) {
    return {
      selected: maxAttachments <= 0 ? [] : [...refs],
      capped: maxAttachments <= 0 && refs.length > 0
    }
  }
  const indexed = refs.map((ref, order) => ({ ref, order }))
  const chosen = indexed
    .filter((e) => pinnedRootItemIndex !== undefined && e.ref.itemIndex === pinnedRootItemIndex)
    .slice(0, maxAttachments)
  const byItem = new Map<number, typeof indexed>()
  for (const entry of indexed) {
    if (entry.ref.itemIndex !== pinnedRootItemIndex) {
      const list = byItem.get(entry.ref.itemIndex) ?? []
      list.push(entry)
      byItem.set(entry.ref.itemIndex, list)
    }
  }
  for (const itemIndex of [...byItem.keys()].toReversed()) {
    for (const entry of byItem.get(itemIndex)!) {
      if (chosen.length >= maxAttachments) {
        break
      }
      chosen.push(entry)
    }
    if (chosen.length >= maxAttachments) {
      break
    }
  }
  chosen.sort((a, b) => a.order - b.order)
  return { selected: chosen.map((c) => c.ref), capped: true }
}

export async function resolveLarkTopicHistoryAttachments(params: {
  items: readonly ConnectorContextItem[]
  attachments?: readonly LarkTopicAttachmentRef[]
  pinnedRootItemIndex?: number
  skippedDisallowedAttachments?: boolean
  usedAttachmentCount?: number
  usedInlineImageBytes?: number
  agent?: string
  ensureChat?: () => Promise<unknown> | undefined
  timeoutMs?: number
}): Promise<{ items: ConnectorContextItem[]; images: string[]; note?: string }> {
  const notices: string[] = params.skippedDisallowedAttachments
    ? [SKIPPED_TOPIC_ATTACHMENTS_NOTE]
    : []
  const allRefs = params.attachments ?? []
  const remainingSlots = Math.max(0, MAX_INBOUND_ATTACHMENTS - (params.usedAttachmentCount ?? 0))
  const { selected, capped } = selectTopicAttachmentRefs(
    allRefs,
    remainingSlots,
    params.pinnedRootItemIndex
  )
  if (capped) {
    notices.push(
      `Only the first ${MAX_INBOUND_ATTACHMENTS} attachments were attached; send the rest separately.`
    )
  }
  if (selected.length === 0) {
    return {
      items: [...params.items],
      images: [],
      ...(notices.length > 0 ? { note: notices.join('\n') } : {})
    }
  }

  const limits = askerImageLimits(params.agent)
  const downloaders = new WeakMap(selected.map((ref) => [ref.source.item, ref.source.download]))
  const resolved = await resolveInboundAttachments(
    {
      listAttachments: () => selected.map((ref) => ref.source.item),
      downloadAttachment: (item, opts) =>
        downloaders.get(item)?.(item, opts) ??
        Promise.reject(new Error('missing topic attachment downloader'))
    },
    null,
    {
      agent: params.agent,
      ensureChat: params.ensureChat,
      maxAttachments: selected.length,
      maxTotalInlineBytes: Math.max(0, limits.maxTotalBytes - (params.usedInlineImageBytes ?? 0)),
      capNoticeLimit: MAX_INBOUND_ATTACHMENTS,
      signal: AbortSignal.timeout(params.timeoutMs ?? TOPIC_HISTORY_ATTACHMENTS_TIMEOUT_MS)
    }
  )
  resolved.notice?.split('\n').forEach((line) => {
    if (line && !notices.includes(line)) {
      notices.push(line)
    }
  })

  const linesByItem = new Map<number, string[]>()
  selected.forEach((ref, idx) => {
    const line = resolved.promptLines[idx]
    if (line) {
      const bucket = linesByItem.get(ref.itemIndex) ?? []
      bucket.push(line)
      linesByItem.set(ref.itemIndex, bucket)
    }
  })
  const items = params.items.map((item, idx) => {
    const lines = linesByItem.get(idx)
    return lines?.length && 'text' in item
      ? { ...item, text: formatInboundPromptWithAttachments([item.text], lines) }
      : item
  })
  return {
    items,
    images: resolved.inlineImagePaths,
    ...(notices.length > 0 ? { note: notices.join('\n') } : {})
  }
}
