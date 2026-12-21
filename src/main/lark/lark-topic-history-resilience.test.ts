// Resilience tests for Feishu/Lark topic history timeouts, 429 Retry-After cancellation, and long-post stub preservation.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import {
  APP_SCOUT,
  cleanupTopicHarness,
  createTopicHarness,
  historyTextMsg,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'
import { LarkRestClient } from './lark-rest-client'
import { TOPIC_HISTORY_MAX_MESSAGE_CHARS } from './lark-topic-history'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const png = (fill: number) =>
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(32).fill(fill)])
const PNG_A = png(1)
const PNG_B = png(2)

const ctxText = (item: unknown): string =>
  item && typeof item === 'object' && 'text' in item && typeof item.text === 'string'
    ? item.text
    : ''

const postWithImgs = (text: string, imageKeys: string[], withBotAt = false): string =>
  JSON.stringify({
    title: '',
    content: [
      [
        ...(withBotAt ? [{ tag: 'at', user_id: '@_user_1' }] : []),
        { tag: 'text', text },
        ...imageKeys.map((image_key) => ({ tag: 'img', image_key }))
      ]
    ]
  })

const rawMsg = (
  id: string,
  threadId: string,
  createTime: string,
  msgType: string,
  content: string,
  rootId?: string
): Record<string, unknown> => ({
  message_id: id,
  chat_id: 'oc_topic_grp',
  thread_id: threadId,
  ...(rootId ? { root_id: rootId } : {}),
  msg_type: msgType,
  create_time: createTime,
  sender: {
    id: 'ou_member_sam',
    id_type: 'open_id',
    sender_type: 'user',
    tenant_key: 'tenant_fixture'
  },
  body: { content }
})

describe('Feishu/Lark topic history attachment resilience', () => {
  const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
  let storeDir = ''
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    storeDir = mkdtempSync(join(tmpdir(), 'lark-topic-resilience-'))
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    const unused = () => {
      throw new Error('unused')
    }
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: unused,
      decryptString: unused
    })
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(storeDir, { hasSession: () => true })
    )
  })

  afterEach(async () => {
    setAgentSessionAttachmentStore(null)
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    await cleanupTopicHarness(tracker)
    rmSync(storeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('keeps already-listed root screenshot and text when forward expansion and member lookup exceed the history deadline', async () => {
    const hSlow = await createTopicHarness(tracker, {
      topicHistoryTimeoutMs: 160,
      getMessageDelayMs: 110,
      chatMembersDelayMs: 120,
      threadMessages: {
        omt_slow: [
          rawMsg(
            'om_slow_root',
            'omt_slow',
            '1700000001000',
            'image',
            JSON.stringify({ image_key: 'img_slow_root' })
          ),
          rawMsg(
            'om_slow_fwd',
            'omt_slow',
            '1700000002000',
            'merge_forward',
            'Merged and Forwarded Message',
            'om_slow_root'
          ),
          historyTextMsg({
            id: 'om_slow_note',
            threadId: 'omt_slow',
            rootId: 'om_slow_root',
            createTime: '1700000003000',
            senderId: 'ou_member_sam',
            senderType: 'user',
            text: 'Earlier note must survive slow enrichment'
          })
        ]
      },
      messagesById: {
        om_slow_fwd: [
          {
            message_id: 'om_slow_fwd',
            chat_id: 'oc_topic_grp',
            msg_type: 'merge_forward',
            create_time: '1700000002000',
            sender: { id: 'ou_member_sam', sender_type: 'user' },
            body: { content: 'Merged and Forwarded Message' }
          },
          {
            message_id: 'om_slow_child',
            msg_type: 'text',
            create_time: '1700000001500',
            sender: { id: 'ou_unknown_child', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'Child message' }) }
          }
        ]
      }
    })
    hSlow.server.addResource('om_slow_root', 'img_slow_root', {
      bytes: PNG_A,
      contentType: 'image/png'
    })
    await hSlow.push(APP_SCOUT, {
      id: 'om_slow_ask',
      threadId: 'omt_slow',
      rootId: 'om_slow_root',
      createTime: '1700000004000',
      text: '@_user_1 inspect slow topic'
    })
    await vi.waitFor(() => expect(hSlow.fake.turns).toHaveLength(1))
    const slowTurn = hSlow.fake.turns[0]!
    expect(slowTurn.asker?.context.some((c) => c.kind === 'unreadable')).toBe(false)
    expect(slowTurn.images).toHaveLength(1)
    expect(Buffer.from(readFileSync(slowTurn.images![0]!))).toEqual(PNG_A)
    expect(ctxText(slowTurn.asker!.context[2])).toBe('Earlier note must survive slow enrichment')
  })

  it('preserves [image] stub on a 2001-char capped root post and avoids blocking serialized turns on 429 Retry-After', async () => {
    const h = await createTopicHarness(tracker, {
      threadMessages: {
        omt_long: [
          rawMsg(
            'om_long_root',
            'omt_long',
            '1700000010000',
            'post',
            postWithImgs('x'.repeat(2001), ['img_long_root'])
          )
        ],
        omt_429: [
          rawMsg(
            'om_429_root',
            'omt_429',
            '1700000020000',
            'image',
            JSON.stringify({ image_key: 'img_429_shot' })
          )
        ]
      }
    })
    for (const key of ['img_l1', 'img_l2', 'img_l3', 'img_l4']) {
      h.server.addResource('om_long_ask', key, { bytes: PNG_B, contentType: 'image/png' })
    }
    h.server.addResource('om_429_root', 'img_429_shot', {
      status: 429,
      contentType: 'application/json',
      headers: { 'Retry-After': '15' },
      bytes: Buffer.from(JSON.stringify({ code: 99991400, msg: 'rate limited' }))
    })

    // 1) 4 own images exhaust the cap while a 2001-char root post keeps its [image] stub intact.
    await h.server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_long_ask',
        chat_id: 'oc_topic_grp',
        chat_type: 'group',
        thread_id: 'omt_long',
        root_id: 'om_long_root',
        create_time: '1700000011000',
        message_type: 'post',
        content: postWithImgs(' check all four', ['img_l1', 'img_l2', 'img_l3', 'img_l4'], true),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() => expect(h.fake.turns).toHaveLength(1))
    const longRootText = ctxText(h.fake.turns[0]!.asker!.context[0])
    expect(longRootText.length).toBeLessThanOrEqual(TOPIC_HISTORY_MAX_MESSAGE_CHARS)
    expect(longRootText.endsWith(' [image]')).toBe(true)

    // 2) Resource 429 with Retry-After: 15 neither waits 15s nor stalls the next turn in the topic.
    const startedAt = Date.now()
    await Promise.all([
      h.push(APP_SCOUT, {
        id: 'om_429_ask_1',
        threadId: 'omt_429',
        rootId: 'om_429_root',
        createTime: '1700000021000',
        text: '@_user_1 first on 429'
      }),
      h.push(APP_SCOUT, {
        id: 'om_429_ask_2',
        threadId: 'omt_429',
        rootId: 'om_429_root',
        createTime: '1700000022000',
        text: '@_user_1 second turn proceeds'
      })
    ])
    await vi.waitFor(() => expect(h.fake.turns).toHaveLength(3), { timeout: 8_000 })
    expect(Date.now() - startedAt).toBeLessThan(8_000)
    expect(h.server.resourceRequests.filter((r) => r.fileKey === 'img_429_shot')).toHaveLength(1)
    expect(h.fake.turns[1]!.prompt).toBe('first on 429')
    expect(h.fake.turns[2]!.prompt).toBe('second turn proceeds')

    // 3) Direct transport retry wait honors AbortSignal cancellation rather than sleeping Retry-After.
    const directClient = new LarkRestClient({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'lark',
      baseUrl: h.server.baseUrl,
      maxRateLimitRetries: 1
    })
    const abortStart = Date.now()
    await expect(
      directClient.downloadMessageResource({
        messageId: 'om_429_root',
        fileKey: 'img_429_shot',
        type: 'image',
        maxBytes: 1024,
        signal: AbortSignal.timeout(80)
      })
    ).rejects.toThrow()
    expect(Date.now() - abortStart).toBeLessThan(5_000)
    expect(h.server.resourceRequests.filter((r) => r.fileKey === 'img_429_shot')).toHaveLength(2)
  })
})
