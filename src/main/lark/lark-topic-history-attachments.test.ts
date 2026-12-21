// End-to-end Feishu/Lark group-topic attachment and merge_forward history tests.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  connectorAskerPrompt,
  connectorMessageShownText
} from '../../shared/connector-asker-prompt'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import {
  APP_EXTERNAL,
  APP_SCOUT,
  cleanupTopicHarness,
  createTopicHarness,
  historyTextMsg,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'
import { larkConversationExternalId } from './lark-message-text'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const png = (fill: number) =>
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(32).fill(fill)])
const PNG_A = png(1)
const PNG_B = png(2)
const PNG_C = png(3)
const PNG_D = png(4)
const PDF = Buffer.from('%PDF-1.7 topic attachment fixture')

const rawMsg = (input: {
  id: string
  threadId: string
  rootId?: string
  createTime: string
  senderId: string
  senderType?: 'user' | 'app'
  msgType: string
  content: string
}): Record<string, unknown> => {
  const senderType = input.senderType ?? 'user'
  return {
    message_id: input.id,
    chat_id: 'oc_topic_grp',
    thread_id: input.threadId,
    ...(input.rootId ? { root_id: input.rootId } : {}),
    msg_type: input.msgType,
    create_time: input.createTime,
    sender: {
      id: input.senderId,
      id_type: senderType === 'user' ? 'open_id' : 'app_id',
      sender_type: senderType,
      tenant_key: 'tenant_fixture'
    },
    body: { content: input.content }
  }
}

const imgMsg = (
  id: string,
  threadId: string,
  createTime: string,
  senderId: string,
  imageKey: string,
  rootId?: string,
  senderType: 'user' | 'app' = 'user'
) =>
  rawMsg({
    id,
    threadId,
    rootId,
    createTime,
    senderId,
    senderType,
    msgType: 'image',
    content: JSON.stringify({ image_key: imageKey })
  })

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

describe('Feishu/Lark group topic attachments and merge_forward expansion', () => {
  const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
  let storeDir = ''
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    storeDir = mkdtempSync(join(tmpdir(), 'lark-topic-attach-store-'))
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

  const createHarness = (options?: Parameters<typeof createTopicHarness>[1]) =>
    createTopicHarness(tracker, options)

  it('keeps image-only topic roots, post inline images, files, and stickers, and supports bare @mention on an image root', async () => {
    const threadMessages: Record<string, Record<string, unknown>[]> = {
      omt_media: [
        imgMsg('om_root_img', 'omt_media', '1700000001000', 'ou_member_sam', 'img_root_shot'),
        rawMsg({
          id: 'om_post_img',
          threadId: 'omt_media',
          rootId: 'om_root_img',
          createTime: '1700000002000',
          senderId: 'ou_owner_ada',
          msgType: 'post',
          content: JSON.stringify({
            title: 'Checkout state',
            content: [
              [
                { tag: 'text', text: 'Repro after clicking save ' },
                { tag: 'img', image_key: 'img_post_shot' }
              ]
            ]
          })
        }),
        rawMsg({
          id: 'om_file_1',
          threadId: 'omt_media',
          rootId: 'om_root_img',
          createTime: '1700000003000',
          senderId: 'ou_member_sam',
          msgType: 'file',
          content: JSON.stringify({ file_key: 'file_crash_log', file_name: 'crash.pdf' })
        }),
        rawMsg({
          id: 'om_sticker_1',
          threadId: 'omt_media',
          rootId: 'om_root_img',
          createTime: '1700000003500',
          senderId: 'ou_member_sam',
          msgType: 'sticker',
          content: JSON.stringify({ file_key: 'sticker_1' })
        }),
        historyTextMsg({
          id: 'om_mention_1',
          threadId: 'omt_media',
          rootId: 'om_root_img',
          createTime: '1700000004000',
          senderId: 'ou_owner_ada',
          senderType: 'user',
          text: '@_user_1 please inspect this'
        })
      ],
      omt_bare_img: [
        imgMsg(
          'om_bare_img_root',
          'omt_bare_img',
          '1700000010000',
          'ou_member_sam',
          'img_bare_root'
        ),
        historyTextMsg({
          id: 'om_bare_img_ask',
          threadId: 'omt_bare_img',
          rootId: 'om_bare_img_root',
          createTime: '1700000011000',
          senderId: 'ou_owner_ada',
          senderType: 'user',
          text: '@_user_1'
        })
      ]
    }

    const { server, fake, push } = await createHarness({ threadMessages })
    server.addResource('om_root_img', 'img_root_shot', { bytes: PNG_A, contentType: 'image/png' })
    server.addResource('om_post_img', 'img_post_shot', { bytes: PNG_B, contentType: 'image/png' })
    server.addResource('om_file_1', 'file_crash_log', {
      bytes: PDF,
      contentType: 'application/pdf'
    })
    server.addResource('om_bare_img_root', 'img_bare_root', {
      bytes: PNG_C,
      contentType: 'image/png'
    })

    await push(APP_SCOUT, {
      id: 'om_mention_1',
      threadId: 'omt_media',
      rootId: 'om_root_img',
      createTime: '1700000004000',
      text: '@_user_1 please inspect this'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))

    const turn = fake.turns[0]!
    expect(turn.prompt).toBe('please inspect this')
    expect(turn.asker?.text).toBe('please inspect this')
    expect(turn.asker?.note).toBeUndefined()
    expect(turn.images).toHaveLength(2)
    expect(Buffer.from(readFileSync(turn.images![0]!))).toEqual(PNG_A)
    expect(Buffer.from(readFileSync(turn.images![1]!))).toEqual(PNG_B)

    const ctx = turn.asker!.context
    expect(ctx).toHaveLength(4)
    expect(ctx[0]).toMatchObject({ kind: 'earlier', userId: 'ou_member_sam', name: 'Sam' })
    expect(ctxText(ctx[0])).toContain('[image]')
    expect(ctxText(ctx[0])).toContain(`saved at ${turn.images![0]!}`)
    expect(ctxText(ctx[1])).toContain('Checkout state\nRepro after clicking save [image]')
    expect(ctxText(ctx[1])).toContain(`saved at ${turn.images![1]!}`)
    expect(ctxText(ctx[2])).toContain('[file: crash.pdf]')
    expect(ctxText(ctx[2])).toContain('saved at')
    expect(ctx[3]).toEqual({
      kind: 'earlier',
      userId: 'ou_member_sam',
      name: 'Sam',
      text: '[sticker]'
    })
    expect(server.ops.some((op) => op.content?.includes('Skipped unsupported attachment'))).toBe(
      false
    )
    expect(connectorMessageShownText(connectorAskerPrompt('lark', turn.asker!).text)).toBe(
      'please inspect this'
    )

    // Bare @mention on a pure-image topic root still sees the topic context and image.
    await push(APP_SCOUT, {
      id: 'om_bare_img_ask',
      threadId: 'omt_bare_img',
      rootId: 'om_bare_img_root',
      createTime: '1700000011000',
      text: '@_user_1'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(2))
    const bareTurn = fake.turns[1]!
    expect(bareTurn.prompt).toBe('@Scout')
    expect(bareTurn.images).toHaveLength(1)
    expect(Buffer.from(readFileSync(bareTurn.images![0]!))).toEqual(PNG_C)
    expect(bareTurn.asker?.note).toContain('Respond to the topic context above')
  })

  it('enforces sender admission for topic attachments in private vs allowed groups', async () => {
    const hPriv = await createHarness({
      threadMessages: {
        omt_priv: [
          imgMsg('om_out_img', 'omt_priv', '1700000001000', 'ou_teammate_lin', 'img_outsider'),
          imgMsg(
            'om_bot_img',
            'omt_priv',
            '1700000002000',
            APP_EXTERNAL,
            'img_ext_bot',
            'om_out_img',
            'app'
          ),
          imgMsg(
            'om_sam_img',
            'omt_priv',
            '1700000003000',
            'ou_member_sam',
            'img_sam_ok',
            'om_out_img'
          ),
          historyTextMsg({
            id: 'om_priv_ask',
            threadId: 'omt_priv',
            rootId: 'om_out_img',
            createTime: '1700000004000',
            senderId: 'ou_owner_ada',
            senderType: 'user',
            text: '@_user_1 check screenshots'
          })
        ]
      }
    })
    hPriv.server.addResource('om_out_img', 'img_outsider', {
      bytes: PNG_A,
      contentType: 'image/png'
    })
    hPriv.server.addResource('om_bot_img', 'img_ext_bot', {
      bytes: PNG_B,
      contentType: 'image/png'
    })
    hPriv.server.addResource('om_sam_img', 'img_sam_ok', { bytes: PNG_C, contentType: 'image/png' })

    await hPriv.push(APP_SCOUT, {
      id: 'om_priv_ask',
      threadId: 'omt_priv',
      rootId: 'om_out_img',
      createTime: '1700000004000',
      text: '@_user_1 check screenshots'
    })
    await vi.waitFor(() => expect(hPriv.fake.turns).toHaveLength(1))

    const privTurn = hPriv.fake.turns[0]!
    expect(hPriv.server.resourceRequests.map((r) => r.fileKey)).toEqual(['img_sam_ok'])
    expect(privTurn.images).toHaveLength(1)
    expect(Buffer.from(readFileSync(privTurn.images![0]!))).toEqual(PNG_C)
    expect(privTurn.asker?.context[0]).toEqual({
      kind: 'no_access',
      userId: 'ou_teammate_lin',
      name: 'Lin',
      text: '[image]'
    })
    expect(privTurn.asker?.context[1]).toEqual({ kind: 'bot', text: '[image]' })
    expect(privTurn.asker?.note).toContain('Skipped attachments from earlier topic messages')

    // In an allowed group ("Who can ask"), group member Lin's root image is downloaded.
    const hAllowed = await createHarness({
      allowedGroups: ['oc_topic_grp'],
      threadMessages: {
        omt_allowed: [
          imgMsg(
            'om_lin_root',
            'omt_allowed',
            '1700000001000',
            'ou_teammate_lin',
            'img_lin_allowed'
          ),
          historyTextMsg({
            id: 'om_allowed_ask',
            threadId: 'omt_allowed',
            rootId: 'om_lin_root',
            createTime: '1700000002000',
            senderId: 'ou_owner_ada',
            senderType: 'user',
            text: '@_user_1 look at Lin screenshot'
          })
        ]
      }
    })
    hAllowed.server.addResource('om_lin_root', 'img_lin_allowed', {
      bytes: PNG_D,
      contentType: 'image/png'
    })
    await hAllowed.push(APP_SCOUT, {
      id: 'om_allowed_ask',
      threadId: 'omt_allowed',
      rootId: 'om_lin_root',
      createTime: '1700000002000',
      text: '@_user_1 look at Lin screenshot'
    })
    await vi.waitFor(() => expect(hAllowed.fake.turns).toHaveLength(1))
    expect(hAllowed.fake.turns[0]!.images).toHaveLength(1)
    expect(Buffer.from(readFileSync(hAllowed.fake.turns[0]!.images![0]!))).toEqual(PNG_D)
  })

  it('expands merge_forward items in topic history with child fallback, admission checks, and fetch-failure degradation', async () => {
    const { server, fake, push } = await createHarness({
      threadMessages: {
        omt_fwd: [
          rawMsg({
            id: 'om_topic_fwd_ok',
            threadId: 'omt_fwd',
            createTime: '1700000001000',
            senderId: 'ou_member_sam',
            msgType: 'merge_forward',
            content: 'Merged and Forwarded Message'
          }),
          rawMsg({
            id: 'om_topic_fwd_missing',
            threadId: 'omt_fwd',
            rootId: 'om_topic_fwd_ok',
            createTime: '1700000002000',
            senderId: 'ou_member_sam',
            msgType: 'merge_forward',
            content: 'Merged and Forwarded Message'
          }),
          rawMsg({
            id: 'om_out_fwd',
            threadId: 'omt_fwd',
            rootId: 'om_topic_fwd_ok',
            createTime: '1700000002500',
            senderId: 'ou_teammate_lin',
            msgType: 'merge_forward',
            content: 'Merged and Forwarded Message'
          }),
          historyTextMsg({
            id: 'om_fwd_ask',
            threadId: 'omt_fwd',
            rootId: 'om_topic_fwd_ok',
            createTime: '1700000003000',
            senderId: 'ou_owner_ada',
            senderType: 'user',
            text: '@_user_1 summarize forwarded bundle'
          })
        ]
      },
      messagesById: {
        om_topic_fwd_ok: [
          {
            message_id: 'om_topic_fwd_ok',
            chat_id: 'oc_topic_grp',
            msg_type: 'merge_forward',
            create_time: '1700000001000',
            sender: { id: 'ou_member_sam', sender_type: 'user' },
            body: { content: 'Merged and Forwarded Message' }
          },
          {
            message_id: 'om_fwd_c1',
            msg_type: 'text',
            create_time: '1700000000100',
            sender: { id: 'ou_teammate_lin', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'Error trace from staging' }) }
          },
          {
            message_id: 'om_fwd_c2',
            msg_type: 'image',
            create_time: '1700000000200',
            sender: { id: 'ou_teammate_lin', sender_type: 'user' },
            body: { content: JSON.stringify({ image_key: 'img_fwd_child' }) }
          },
          {
            message_id: 'om_fwd_c3',
            msg_type: 'file',
            create_time: '1700000000300',
            sender: { id: 'ou_member_sam', sender_type: 'user' },
            body: { content: JSON.stringify({ file_key: 'file_fwd_child', file_name: 'dump.pdf' }) }
          }
        ],
        om_out_fwd: [
          {
            message_id: 'om_out_fwd',
            chat_id: 'oc_topic_grp',
            msg_type: 'merge_forward',
            create_time: '1700000002500',
            sender: { id: 'ou_teammate_lin', sender_type: 'user' },
            body: { content: 'Merged and Forwarded Message' }
          },
          {
            message_id: 'om_out_c1',
            msg_type: 'image',
            create_time: '1700000002100',
            sender: { id: 'ou_teammate_lin', sender_type: 'user' },
            body: { content: JSON.stringify({ image_key: 'img_out_fwd_secret' }) }
          }
        ]
      }
    })
    server.addResource('om_topic_fwd_ok', 'img_fwd_child', {
      bytes: PNG_A,
      contentType: 'image/png'
    })
    server.addResource('om_topic_fwd_ok', 'file_fwd_child', {
      status: 400,
      contentType: 'application/json',
      bytes: Buffer.from(JSON.stringify({ code: 234003, msg: 'File not in msg' }))
    })
    server.addResource('om_fwd_c3', 'file_fwd_child', {
      bytes: PDF,
      contentType: 'application/pdf'
    })
    server.addResource('om_out_fwd', 'img_out_fwd_secret', {
      bytes: PNG_B,
      contentType: 'image/png'
    })

    await push(APP_SCOUT, {
      id: 'om_fwd_ask',
      threadId: 'omt_fwd',
      rootId: 'om_topic_fwd_ok',
      createTime: '1700000003000',
      text: '@_user_1 summarize forwarded bundle'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))

    const turn = fake.turns[0]!
    expect(turn.images).toHaveLength(1)
    expect(Buffer.from(readFileSync(turn.images![0]!))).toEqual(PNG_A)
    expect(server.resourceRequests.some((r) => r.fileKey === 'img_out_fwd_secret')).toBe(false)
    expect(ctxText(turn.asker!.context[0])).toContain('Lin: Error trace from staging')
    expect(ctxText(turn.asker!.context[0])).toContain('dump.pdf')
    expect(ctxText(turn.asker!.context[0])).toContain(`saved at ${turn.images![0]!}`)
    expect(turn.asker!.context[1]).toEqual({
      kind: 'earlier',
      userId: 'ou_member_sam',
      name: 'Sam',
      text: '[Merged and forwarded messages]'
    })
    expect(ctxText(turn.asker!.context[2])).toContain('Lin: [image]')
    expect(turn.asker?.note).toContain('Skipped attachments from earlier topic messages')
  })

  it('shares the 4-attachment cap across own + topic images (prioritizing root and newest) and preserves history on download failure', async () => {
    const { server, fake, stateStore, push } = await createHarness({
      threadMessages: {
        omt_cap: [
          imgMsg('om_cap_root', 'omt_cap', '1700000001000', 'ou_member_sam', 'img_cap_root'),
          imgMsg(
            'om_cap_mid_1',
            'omt_cap',
            '1700000002000',
            'ou_member_sam',
            'img_cap_mid_1',
            'om_cap_root'
          ),
          imgMsg(
            'om_cap_mid_2',
            'omt_cap',
            '1700000003000',
            'ou_member_sam',
            'img_cap_mid_2',
            'om_cap_root'
          ),
          imgMsg(
            'om_cap_latest',
            'omt_cap',
            '1700000004000',
            'ou_member_sam',
            'img_cap_latest',
            'om_cap_root'
          )
        ],
        omt_full: [
          imgMsg('om_full_root', 'omt_full', '1700000008000', 'ou_member_sam', 'img_topic_skipped')
        ],
        omt_fail_dl: [
          imgMsg('om_fail_root', 'omt_fail_dl', '1700000010000', 'ou_member_sam', 'img_forbidden'),
          historyTextMsg({
            id: 'om_fail_note',
            threadId: 'omt_fail_dl',
            rootId: 'om_fail_root',
            createTime: '1700000011000',
            senderId: 'ou_member_sam',
            senderType: 'user',
            text: 'Text context stays intact'
          })
        ]
      }
    })
    for (const [msgId, key, bytes] of [
      ['om_cap_trigger', 'img_own_1', PNG_A],
      ['om_cap_trigger', 'img_own_2', PNG_A],
      ['om_cap_root', 'img_cap_root', PNG_B],
      ['om_cap_mid_1', 'img_cap_mid_1', PNG_C],
      ['om_cap_mid_2', 'img_cap_mid_2', PNG_C],
      ['om_cap_latest', 'img_cap_latest', PNG_D],
      ['om_full_ask', 'img_f1', PNG_A],
      ['om_full_ask', 'img_f2', PNG_A],
      ['om_full_ask', 'img_f3', PNG_A],
      ['om_full_ask', 'img_f4', PNG_A],
      ['om_full_root', 'img_topic_skipped', PNG_B]
    ] as const) {
      server.addResource(msgId, key, { bytes, contentType: 'image/png' })
    }
    server.addResource('om_fail_root', 'img_forbidden', {
      status: 403,
      contentType: 'application/json',
      bytes: Buffer.from(JSON.stringify({ code: 99991672, msg: 'missing im:resource' }))
    })

    // 2 own + 4 topic => 2 own + root + latest (4 total).
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_cap_trigger',
        chat_id: 'oc_topic_grp',
        chat_type: 'group',
        thread_id: 'omt_cap',
        root_id: 'om_cap_root',
        create_time: '1700000005000',
        message_type: 'post',
        content: postWithImgs(' compare these', ['img_own_1', 'img_own_2'], true),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))

    const capTurn = fake.turns[0]!
    expect(capTurn.images).toHaveLength(4)
    expect(Buffer.from(readFileSync(capTurn.images![0]!))).toEqual(PNG_A)
    expect(Buffer.from(readFileSync(capTurn.images![1]!))).toEqual(PNG_A)
    expect(Buffer.from(readFileSync(capTurn.images![2]!))).toEqual(PNG_B)
    expect(Buffer.from(readFileSync(capTurn.images![3]!))).toEqual(PNG_D)
    expect(server.resourceRequests.map((r) => r.fileKey).toSorted()).toEqual([
      'img_cap_latest',
      'img_cap_root',
      'img_own_1',
      'img_own_2'
    ])
    expect(capTurn.asker?.text).toContain(`saved at ${capTurn.images![0]!}`)
    expect(capTurn.asker?.text).not.toContain(`saved at ${capTurn.images![2]!}`)
    expect(ctxText(capTurn.asker!.context[0])).toContain(`saved at ${capTurn.images![2]!}`)
    expect(capTurn.asker!.context[1]).toEqual({
      kind: 'earlier',
      userId: 'ou_member_sam',
      name: 'Sam',
      text: '[image]'
    })
    expect(ctxText(capTurn.asker!.context[3])).toContain(`saved at ${capTurn.images![3]!}`)
    expect(capTurn.asker?.note).toContain('Only the first 4 attachments were attached')

    // 4 own + 1 topic => 0 topic downloads, stub preserved.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_full_ask',
        chat_id: 'oc_topic_grp',
        chat_type: 'group',
        thread_id: 'omt_full',
        root_id: 'om_full_root',
        create_time: '1700000009000',
        message_type: 'post',
        content: postWithImgs(' check four', ['img_f1', 'img_f2', 'img_f3', 'img_f4'], true),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(2))
    expect(server.resourceRequests.some((r) => r.fileKey === 'img_topic_skipped')).toBe(false)
    expect(fake.turns[1]!.asker?.context).toEqual([
      { kind: 'earlier', userId: 'ou_member_sam', name: 'Sam', text: '[image]' }
    ])

    // 403 download failure preserves stub + text context + advances watermark.
    await push(APP_SCOUT, {
      id: 'om_fail_ask',
      threadId: 'omt_fail_dl',
      rootId: 'om_fail_root',
      createTime: '1700000012000',
      text: '@_user_1 check anyway'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(3))
    const failTurn = fake.turns[2]!
    expect(failTurn.images).toBeUndefined()
    expect(ctxText(failTurn.asker!.context[0])).toContain('not attached: missing file permissions')
    expect(failTurn.asker!.context[1]).toEqual({
      kind: 'earlier',
      userId: 'ou_member_sam',
      name: 'Sam',
      text: 'Text context stays intact'
    })
    expect(
      stateStore.findThread(APP_SCOUT, { threadId: 'omt_fail_dl' })?.lastHandledCreateTime
    ).toBe('1700000012000')
  })

  it('skips re-downloading root image after watermark, re-downloads on deleted-chat reset, and avoids duplicating buffered text+image posts', async () => {
    const msgs: Record<string, unknown>[] = [
      imgMsg('om_wm_root', 'omt_wm', '1700000001000', 'ou_member_sam', 'img_wm_root'),
      historyTextMsg({
        id: 'om_wm_ask_1',
        threadId: 'omt_wm',
        rootId: 'om_wm_root',
        createTime: '1700000002000',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 first look'
      })
    ]
    const { server, fake, push } = await createHarness({ threadMessages: { omt_wm: msgs } })
    server.addResource('om_wm_root', 'img_wm_root', { bytes: PNG_A, contentType: 'image/png' })
    server.addResource('om_wm_post', 'img_wm_post', { bytes: PNG_B, contentType: 'image/png' })

    await push(APP_SCOUT, {
      id: 'om_wm_ask_1',
      threadId: 'omt_wm',
      rootId: 'om_wm_root',
      createTime: '1700000002000',
      text: '@_user_1 first look'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))
    expect(server.resourceRequests.map((r) => r.fileKey)).toEqual(['img_wm_root'])

    const linBody = postWithImgs('Here is the teammate view ', ['img_lin_ignored'])
    const samBody = postWithImgs('Here is the updated view ', ['img_wm_post'])
    msgs.push(
      rawMsg({
        id: 'om_wm_lin_post',
        threadId: 'omt_wm',
        rootId: 'om_wm_root',
        createTime: '1700000002500',
        senderId: 'ou_teammate_lin',
        msgType: 'post',
        content: linBody
      }),
      rawMsg({
        id: 'om_wm_post',
        threadId: 'omt_wm',
        rootId: 'om_wm_root',
        createTime: '1700000003000',
        senderId: 'ou_member_sam',
        msgType: 'post',
        content: samBody
      }),
      historyTextMsg({
        id: 'om_wm_ask_2',
        threadId: 'omt_wm',
        rootId: 'om_wm_root',
        createTime: '1700000004000',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 check update'
      })
    )
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_teammate_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_wm_lin_post',
        chat_id: 'oc_topic_grp',
        chat_type: 'group',
        thread_id: 'omt_wm',
        root_id: 'om_wm_root',
        create_time: '1700000002500',
        message_type: 'post',
        content: linBody
      }
    })
    await push(APP_SCOUT, {
      id: 'om_wm_ask_2',
      threadId: 'omt_wm',
      rootId: 'om_wm_root',
      createTime: '1700000004000',
      text: '@_user_1 check update'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(2))

    expect(server.resourceRequests.map((r) => r.fileKey)).toEqual(['img_wm_root', 'img_wm_post'])
    expect(fake.turns[1]!.images).toHaveLength(1)
    expect(Buffer.from(readFileSync(fake.turns[1]!.images![0]!))).toEqual(PNG_B)
    expect(fake.turns[1]!.asker?.context).toHaveLength(2)
    expect(fake.turns[1]!.asker?.context[0]).toEqual({
      kind: 'no_access',
      userId: 'ou_teammate_lin',
      name: 'Lin',
      text: 'Here is the teammate view [image]'
    })
    expect(ctxText(fake.turns[1]!.asker!.context[1])).toContain('Here is the updated view [image]')

    // Deleted native chat reset reloads full history from root and re-attaches root + post images.
    fake.gone.add(larkConversationExternalId(APP_SCOUT, 'omt_wm'))
    msgs.push(
      historyTextMsg({
        id: 'om_wm_ask_3',
        threadId: 'omt_wm',
        rootId: 'om_wm_root',
        createTime: '1700000005000',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 fresh chat pick up'
      })
    )
    await push(APP_SCOUT, {
      id: 'om_wm_ask_3',
      threadId: 'omt_wm',
      rootId: 'om_wm_root',
      createTime: '1700000005000',
      text: '@_user_1 fresh chat pick up'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(4))
    const restartedTurn = fake.turns[3]!
    expect(restartedTurn.kind).toBe('start')
    expect(restartedTurn.images).toHaveLength(2)
    expect(Buffer.from(readFileSync(restartedTurn.images![0]!))).toEqual(PNG_A)
    expect(Buffer.from(readFileSync(restartedTurn.images![1]!))).toEqual(PNG_B)
  })
})
