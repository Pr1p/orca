// Bounded Feishu/Lark group-topic history reader.
import { botMemberSource } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { formatLarkAttachmentStub, listLarkMessageAttachments } from './lark-attachments'
import {
  clipTopicText,
  extractCardTitle,
  formatLarkListedMessage,
  TOPIC_HISTORY_MAX_MESSAGE_CHARS
} from './lark-message-text'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import {
  buildTopicContextItems,
  fetchTopicMergeForwards,
  type LarkTopicAttachmentRef,
  type PreparedTopicHistoryEntry
} from './lark-topic-attachments'

export { clipTopicText, extractCardTitle, TOPIC_HISTORY_MAX_MESSAGE_CHARS }
export const TOPIC_HISTORY_MAX_MESSAGES = 20
export const TOPIC_HISTORY_TIMEOUT_MS = 2_000
const PAGE_SIZE = 50
const MAX_SENT_REPLIES = 500
const MAX_MEMBER_PAGES = 5

const sentReplies = new Map<string, string>()
const chatMembers = new Map<string, Promise<Map<string, string>>>()

export function recordLarkSentReply(messageId: string | undefined, text: string): void {
  const clipped = messageId ? clipTopicText(text) : ''
  if (!messageId || !clipped) {
    return
  }
  sentReplies.delete(messageId)
  sentReplies.set(messageId, clipped)
  if (sentReplies.size > MAX_SENT_REPLIES) {
    sentReplies.delete(sentReplies.keys().next().value!)
  }
}

export function lookupLarkSentReply(messageId: string): string | undefined {
  return sentReplies.get(messageId)
}

export function clearLarkTopicHistoryCache(appId?: string): void {
  if (!appId) {
    sentReplies.clear()
    chatMembers.clear()
    return
  }
  const prefix = `${appId}:`
  for (const key of chatMembers.keys()) {
    if (key.startsWith(prefix)) {
      chatMembers.delete(key)
    }
  }
}

function loadChatMembers(
  client: LarkRestClient,
  appId: string,
  chatId: string
): Promise<Map<string, string>> {
  const key = `${appId}:${chatId}`
  const existing = chatMembers.get(key)
  if (existing) {
    return existing
  }
  const fetchAll = async () => {
    const result = new Map<string, string>()
    let pageToken: string | undefined
    try {
      for (let page = 0; page < MAX_MEMBER_PAGES; page += 1) {
        const res = await client.listChatMembers(chatId, {
          pageSize: 100,
          pageToken,
          maxRateLimitRetries: 0
        })
        for (const m of res.items) {
          if (m.name && m.name !== m.openId) {
            result.set(m.openId, m.name)
          }
        }
        if (!res.hasMore || !res.pageToken) {
          return { result, incomplete: false }
        }
        pageToken = res.pageToken
      }
      return { result, incomplete: false }
    } catch {
      return { result, incomplete: true }
    }
  }
  const pending: Promise<Map<string, string>> = fetchAll().then(({ result, incomplete }) => {
    if (incomplete && chatMembers.get(key) === pending) {
      chatMembers.delete(key)
    }
    return result
  })
  chatMembers.set(key, pending)
  return pending
}

export type LarkTopicHistoryResult =
  | {
      status: 'ok'
      items: ConnectorContextItem[]
      senderName?: string
      plainTexts?: ReadonlyMap<number, string>
      attachments?: readonly LarkTopicAttachmentRef[]
      pinnedRootItemIndex?: number
      skippedDisallowedAttachments?: boolean
    }
  | { status: 'failed'; error: unknown }

type HistoryDeps = {
  client: LarkRestClient
  routed: LarkRoutedMessage
  stateStore: LarkStateStore
  watermarkCreateTime?: string
  resolveLocalBotName?: (appId: string) => string | undefined
  timeoutMs?: number
}

const parseMs = (v?: string): number | undefined =>
  v && Number.isFinite(Number(v)) ? Number(v) : undefined

function formatHistoryMessage(
  msg: LarkListedMessage
): Omit<PreparedTopicHistoryEntry, 'msg'> | null {
  const localCardText = msg.senderType !== 'user' ? sentReplies.get(msg.messageId) : undefined
  const baseText = formatLarkListedMessage(msg, { localCardText })
  const attachments = listLarkMessageAttachments(msg.msgType, msg.bodyContent ?? '')
  const stubs = attachments.map(formatLarkAttachmentStub).join(' ')
  const combined = [baseText, stubs].filter(Boolean).join(' ')
  if (!combined) {
    return null
  }
  return {
    text: clipTopicText(combined),
    ...(baseText ? { plainText: clipTopicText(baseText) } : {}),
    attachments
  }
}

export async function readLarkTopicHistory(deps: HistoryDeps): Promise<LarkTopicHistoryResult> {
  const timeoutMs = deps.timeoutMs ?? TOPIC_HISTORY_TIMEOUT_MS
  const deadlineAt = Date.now() + timeoutMs
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('lark_topic_history_timeout')), timeoutMs)
    timer.unref?.()
  })
  const work = fetchHistory(deps, deadlineAt)
  work.catch(() => undefined)
  try {
    return await Promise.race([work, deadline])
  } catch (error) {
    return { status: 'failed', error }
  } finally {
    clearTimeout(timer)
  }
}

async function fetchHistory(
  deps: HistoryDeps,
  deadlineAt: number
): Promise<Extract<LarkTopicHistoryResult, { status: 'ok' }>> {
  const { client, routed, stateStore, watermarkCreateTime } = deps
  const { app, bot, event } = routed
  const reqOpts = {
    containerId: event.threadId!,
    containerIdType: 'thread' as const,
    maxRateLimitRetries: 0
  }
  const wmMs = parseMs(watermarkCreateTime)
  const currentMs = parseMs(event.createTime)

  const page = await client.listMessages({
    ...reqOpts,
    sortType: 'ByCreateTimeDesc',
    pageSize: PAGE_SIZE
  })
  let fetchedRoot: LarkListedMessage | undefined
  if (wmMs === undefined && page.hasMore) {
    const asc = await client.listMessages({ ...reqOpts, sortType: 'ByCreateTimeAsc', pageSize: 2 })
    fetchedRoot =
      (event.rootId ? asc.items.find((m) => m.messageId === event.rootId) : undefined) ??
      asc.items[0]
  }

  const chrono = page.items.toReversed()
  const curIdx = chrono.findIndex((m) => m.messageId === event.messageId)
  const beforeCur =
    curIdx !== -1
      ? chrono.slice(0, curIdx)
      : chrono.filter(
          (m) =>
            m.messageId !== event.messageId &&
            (currentMs === undefined || (parseMs(m.createTime) ?? -Infinity) <= currentMs)
        )
  const prepare = (msg: LarkListedMessage): PreparedTopicHistoryEntry | null => {
    const own =
      msg.senderId &&
      (msg.senderId === app.appId || (app.botOpenId && msg.senderId === app.botOpenId))
    if (msg.deleted || msg.messageId === event.messageId || own) {
      return null
    }
    const formatted = formatHistoryMessage(msg)
    return formatted ? { msg, ...formatted } : null
  }
  const toEntries = (list: LarkListedMessage[]) =>
    list.flatMap((m) => {
      const entry = prepare(m)
      return entry ? [entry] : []
    })

  let selected: PreparedTopicHistoryEntry[]
  let leadMore = false
  let rootMore = false
  let pinnedRootMessageId: string | undefined
  if (wmMs !== undefined) {
    const eligible = toEntries(beforeCur.filter((m) => (parseMs(m.createTime) ?? -Infinity) > wmMs))
    selected = eligible.slice(-TOPIC_HISTORY_MAX_MESSAGES)
    leadMore =
      eligible.length > TOPIC_HISTORY_MAX_MESSAGES ||
      (page.hasMore && (parseMs(chrono[0]?.createTime) ?? Infinity) > wmMs)
  } else {
    const eligible = toEntries(beforeCur)
    const rootMsg =
      fetchedRoot ??
      (event.rootId ? beforeCur.find((m) => m.messageId === event.rootId) : undefined) ??
      beforeCur[0]
    const rootEntry = rootMsg ? prepare(rootMsg) : null
    pinnedRootMessageId = rootEntry?.msg.messageId
    if (!page.hasMore && eligible.length <= TOPIC_HISTORY_MAX_MESSAGES) {
      selected = eligible
    } else if (rootEntry) {
      const rest = eligible.filter((e) => e.msg.messageId !== rootEntry.msg.messageId)
      const tail = rest.slice(-(TOPIC_HISTORY_MAX_MESSAGES - 1))
      selected = [rootEntry, ...tail]
      rootMore = page.hasMore || rest.length > tail.length
    } else {
      selected = eligible.slice(-TOPIC_HISTORY_MAX_MESSAGES)
      leadMore = page.hasMore || eligible.length > selected.length
    }
  }

  const names = new Map<string, string>()
  const addName = (id?: string, name?: string) => {
    if (id && name && name !== id && !names.has(id)) {
      names.set(id, name)
    }
  }
  addName(app.ownerOpenId, app.ownerName)
  addName(app.botOpenId, app.botName)
  addName(app.appId, app.botName)
  bot.members
    .filter((m) => botMemberSource(m) === 'lark' && m.workspaceId === app.appId)
    .forEach((m) => addName(m.id, m.name))
  stateStore.listSeenPeople(app.appId).forEach((p) => addName(p.openId, p.name))
  ;[
    ...event.mentions,
    ...[...page.items, ...(fetchedRoot ? [fetchedRoot] : [])].flatMap((x) => x.mentions ?? [])
  ].forEach((m) => addName(m.openId, m.name))

  const hasPinnedRoot =
    pinnedRootMessageId !== undefined && selected[0]?.msg.messageId === pinnedRootMessageId
  const expandedForwards = await fetchTopicMergeForwards({
    client,
    messages: selected.map((e) => e.msg),
    chatId: event.chatId,
    hasPinnedRoot,
    deadlineAt
  })
  ;[...expandedForwards.values()]
    .flatMap((list) => list.flatMap((m) => m.mentions ?? []))
    .forEach((m) => addName(m.openId, m.name))

  const humanIds = [
    event.senderOpenId,
    ...selected.flatMap((e) =>
      e.msg.senderType === 'user' && e.msg.senderId ? [e.msg.senderId] : []
    ),
    ...[...expandedForwards.values()].flatMap((list) =>
      list.flatMap((m) => (m.senderType === 'user' && m.senderId ? [m.senderId] : []))
    )
  ]
  if (humanIds.some((id) => !names.has(id))) {
    const fetched = await loadChatMembers(client, app.appId, event.chatId)
    fetched.forEach((name, id) => addName(id, name))
  }

  const built = buildTopicContextItems({
    client,
    routed,
    selected,
    expandedForwards,
    names,
    leadMore,
    rootMore,
    hasPinnedRoot,
    resolveLocalBotName: deps.resolveLocalBotName
  })

  return {
    status: 'ok',
    items: built.items,
    senderName: names.get(event.senderOpenId),
    ...(built.plainTexts.size > 0 ? { plainTexts: built.plainTexts } : {}),
    ...(built.attachments.length > 0 ? { attachments: built.attachments } : {}),
    ...(built.pinnedRootItemIndex !== undefined
      ? { pinnedRootItemIndex: built.pinnedRootItemIndex }
      : {}),
    ...(built.skippedDisallowedAttachments ? { skippedDisallowedAttachments: true } : {})
  }
}
