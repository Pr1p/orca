// Lark inbound attachment adapter on the shared connector attachment pipeline.
import { FetchResponseBodyTooLargeError } from '../../shared/network/fetch-response-body'
import {
  formatInboundPromptWithAttachments,
  InboundAttachmentError,
  MAX_INBOUND_ATTACHMENTS,
  resolveInboundAttachments,
  type InboundAttachmentItem
} from '../external-conversations/connector-inbound-attachments'
import { localGroupAllowed, localSenderRole } from '../local-connectors/admission'
import { replyLarkNote } from './lark-bridge-delivery'
import {
  asLarkRecord,
  asLarkString,
  isLarkPermissionPendingError,
  LarkApiError
} from './lark-http-transport'
import {
  ATTACHMENT_ONLY_MSG_TYPES,
  clipTopicText,
  formatLarkListedMessage,
  TOPIC_HISTORY_MAX_MESSAGE_CHARS
} from './lark-message-text'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkInboundMessageEvent } from './lark-ws-events'

const LARK_FILE_TOO_LARGE_CODE = 234037
const LARK_FILE_DEFAULTS = {
  file: { name: 'file', kind: 'file' as const },
  audio: { name: 'audio.opus', mimeType: 'audio/ogg', kind: 'audio' as const },
  media: { name: 'video.mp4', mimeType: 'video/mp4', kind: 'video' as const }
} as const

export function listLarkMessageAttachments(
  msgType: string,
  content: string
): InboundAttachmentItem[] {
  if (msgType !== 'post' && !ATTACHMENT_ONLY_MSG_TYPES.has(msgType)) {
    return []
  }
  let parsed: Record<string, unknown> | null = null
  try {
    parsed = asLarkRecord(JSON.parse(content))
  } catch {
    parsed = null
  }
  const nodes =
    msgType === 'post' && Array.isArray(parsed?.content) ? parsed.content.flat() : [parsed]
  const items: InboundAttachmentItem[] = []
  for (const node of nodes) {
    const data = asLarkRecord(node)
    const kind = msgType === 'post' ? asLarkString(data?.tag) : msgType
    if (kind === 'image' || kind === 'img') {
      items.push({ key: asLarkString(data?.image_key) ?? '', name: 'image', kind: 'image' })
    } else if (kind === 'file' || kind === 'audio' || kind === 'media') {
      const defaults = LARK_FILE_DEFAULTS[kind]
      items.push({
        ...defaults,
        key: asLarkString(data?.file_key) ?? '',
        name: asLarkString(data?.file_name) ?? defaults.name
      })
    } else if (kind === 'sticker') {
      items.push({ key: '', name: 'sticker', kind: 'unsupported' })
    }
  }
  return items
}

export const hasLarkMessageAttachments = (msgType: string, content: string): boolean =>
  listLarkMessageAttachments(msgType, content).length > 0

export const formatLarkAttachmentStub = (item: InboundAttachmentItem): string =>
  item.kind === 'file' && item.name && item.name !== 'file'
    ? `[file: ${item.name}]`
    : item.kind === 'unsupported'
      ? `[${item.name === 'sticker' ? 'sticker' : 'attachment'}]`
      : `[${item.kind}]`

/** Formats one listed topic message, reserving room for attachment stubs when clipping long text. */
export function formatLarkTopicMessage(
  msg: LarkListedMessage,
  localCardText?: string
): { text: string; plainText?: string; attachments: InboundAttachmentItem[] } | null {
  const baseText = formatLarkListedMessage(msg, { localCardText })
  const attachments = listLarkMessageAttachments(msg.msgType, msg.bodyContent ?? '')
  const stubs = attachments.map(formatLarkAttachmentStub).join(' ')
  if (!baseText && !stubs) {
    return null
  }
  const clippedStubs = stubs ? clipTopicText(stubs) : ''
  const text =
    baseText && clippedStubs
      ? clippedStubs.length + 1 >= TOPIC_HISTORY_MAX_MESSAGE_CHARS
        ? clippedStubs
        : `${clipTopicText(baseText, TOPIC_HISTORY_MAX_MESSAGE_CHARS - clippedStubs.length - 1)} ${clippedStubs}`
      : clipTopicText(baseText || clippedStubs)
  return { text, ...(baseText ? { plainText: clipTopicText(baseText) } : {}), attachments }
}

export function canIncludeLarkContextAttachments(
  msg: Pick<LarkListedMessage, 'senderType' | 'senderId'>,
  routed: LarkRoutedMessage
): boolean {
  const { app, bot, event, isGroup } = routed
  if (msg.senderType !== 'user' || !msg.senderId) {
    return false
  }
  return isGroup
    ? localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, msg.senderId) !== null ||
        localGroupAllowed(bot, 'lark', app.appId, event.chatId)
    : msg.senderId === event.senderOpenId
}

export function mapLarkDownloadError(error: unknown): InboundAttachmentError {
  if (error instanceof FetchResponseBodyTooLargeError) {
    return new InboundAttachmentError('too_large', error.message)
  }
  if (error instanceof LarkApiError) {
    const kind =
      error.code === LARK_FILE_TOO_LARGE_CODE || error.httpStatus === 413
        ? 'too_large'
        : error.httpStatus === 403 || isLarkPermissionPendingError(error)
          ? 'permission'
          : 'failed'
    return new InboundAttachmentError(kind, error.message)
  }
  return new InboundAttachmentError('failed')
}

export async function downloadLarkMessageResource(
  client: LarkRestClient,
  messageId: string,
  item: InboundAttachmentItem,
  opts: { maxBytes: number; signal: AbortSignal; maxRateLimitRetries?: number }
): Promise<Buffer> {
  try {
    const { bytes } = await client.downloadMessageResource({
      messageId,
      fileKey: item.key,
      type: item.kind === 'image' ? 'image' : 'file',
      ...opts
    })
    return bytes
  } catch (error) {
    throw mapLarkDownloadError(error)
  }
}

export type LarkAttachmentSource = {
  item: InboundAttachmentItem
  download: (
    item: InboundAttachmentItem,
    opts: { maxBytes: number; signal: AbortSignal }
  ) => Promise<Buffer>
}

export async function prepareLarkInboundMessage(input: {
  client: LarkRestClient
  event: LarkInboundMessageEvent
  text: string
  agent?: string
  ensureChat?: () => Promise<unknown> | undefined
  extraAttachments?: readonly LarkAttachmentSource[]
  extraNotice?: string
}): Promise<{
  text: string
  images: string[]
  extraPromptLines: string[]
  attachmentCount: number
  inlineImageBytes: number
}> {
  const own = listLarkMessageAttachments(input.event.msgType, input.event.content)
  const extra = input.extraAttachments ?? []
  const downloaders = new WeakMap(extra.map((e) => [e.item, e.download]))
  const all = [...own, ...extra.map((e) => e.item)]
  const resolved = await resolveInboundAttachments(
    {
      listAttachments: () => all,
      downloadAttachment: async (item, opts) => {
        const custom = downloaders.get(item)
        if (custom) {
          return custom(item, opts)
        }
        return downloadLarkMessageResource(input.client, input.event.messageId, item, opts)
      }
    },
    input.event,
    { agent: input.agent, ensureChat: input.ensureChat }
  )
  const notice = [input.extraNotice, resolved.notice].filter(Boolean).join('\n')
  if (notice) {
    await replyLarkNote(input.client, input.event.messageId, notice)
  }
  const ownCount = own
    .slice(0, MAX_INBOUND_ATTACHMENTS)
    .filter((item) => item.kind !== 'unsupported').length
  return {
    text: formatInboundPromptWithAttachments([input.text], resolved.promptLines.slice(0, ownCount)),
    images: resolved.inlineImagePaths,
    extraPromptLines: resolved.promptLines.slice(ownCount),
    attachmentCount: Math.min(all.length, MAX_INBOUND_ATTACHMENTS),
    inlineImageBytes: resolved.inlineImageBytes
  }
}
