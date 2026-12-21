// Shared FakeLarkServer + LarkHostService harness for group-topic history tests.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { JournalConnectorReplyRow } from '../../../shared/agent-session/journal/journal-connector-reply'
import type { Bot } from '../../../shared/bot-types'
import type { ConnectorAsker } from '../../../shared/connectors/connector-cloud-contract'
import { makeTestBot } from '../../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import { LarkCredentialStore } from '../lark-credential-store'
import { LarkHostService } from '../lark-host-service'
import { LarkStateStore } from '../lark-state-store'
import { FakeLarkServer, type FakeLarkAppConfig } from './fake-lark-server'

export const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
export const APP_PIP = 'cli_a1b2c3d4e5f60002'
export const APP_EXTERNAL = 'cli_a1b2c3d4e5f60099'

export type CapturedTurn = {
  kind: 'start' | 'send'
  externalId: string
  prompt: string
  images?: readonly string[]
  asker?: ConnectorAsker
}

const historyBase = (
  input: { id: string; chatId?: string; threadId: string; rootId?: string; createTime: string },
  sender: { id: string; type: 'user' | 'app' },
  msgType: string,
  content: unknown
): Record<string, unknown> => ({
  message_id: input.id,
  chat_id: input.chatId ?? 'oc_topic_grp',
  thread_id: input.threadId,
  ...(input.rootId ? { root_id: input.rootId } : {}),
  msg_type: msgType,
  create_time: input.createTime,
  sender: {
    id: sender.id,
    id_type: sender.type === 'user' ? 'open_id' : 'app_id',
    sender_type: sender.type,
    tenant_key: 'tenant_fixture'
  },
  body: { content: JSON.stringify(content) }
})

export const historyTextMsg = (input: {
  id: string
  chatId?: string
  threadId: string
  rootId?: string
  createTime: string
  senderId: string
  senderType: 'user' | 'app'
  text: string
  deleted?: boolean
  mentions?: { key: string; id: string; id_type: string; name: string }[]
}): Record<string, unknown> => ({
  ...historyBase(input, { id: input.senderId, type: input.senderType }, 'text', {
    text: input.text
  }),
  ...(input.deleted ? { deleted: true } : {}),
  ...(input.mentions ? { mentions: input.mentions } : {})
})

/** Matches the real Card JSON 2.0 shape returned by Feishu GET /im/v1/messages (markdown body omitted). */
export const historyCard2Msg = (input: {
  id: string
  threadId: string
  rootId?: string
  createTime: string
  senderId: string
  title: string | null
}): Record<string, unknown> =>
  historyBase(input, { id: input.senderId, type: 'app' }, 'interactive', {
    title: input.title,
    elements: [
      [
        { tag: 'img', image_key: 'img_v3_placeholder' },
        { tag: 'text', text: ' ' }
      ]
    ]
  })

export function topicMentionEvent(input: {
  id: string
  threadId?: string
  rootId?: string
  createTime?: string
  text: string
  botOpenId?: string
  botName?: string
  senderOpenId?: string
}): Record<string, unknown> {
  const mention = {
    key: '@_user_1',
    id: { open_id: input.botOpenId ?? 'ou_bot_scout' },
    name: input.botName ?? 'Scout'
  }
  return {
    sender: { sender_id: { open_id: input.senderOpenId ?? 'ou_owner_ada' }, sender_type: 'user' },
    message: {
      message_id: input.id,
      chat_id: 'oc_topic_grp',
      chat_type: 'group',
      ...(input.threadId ? { thread_id: input.threadId } : {}),
      ...(input.rootId ? { root_id: input.rootId } : {}),
      ...(input.createTime ? { create_time: input.createTime } : {}),
      message_type: 'text',
      content: JSON.stringify({ text: input.text }),
      mentions: [mention]
    }
  }
}

export function makeFakeSeam(preLinked: string[] = []) {
  const linked = new Set<string>(preLinked)
  const gone = new Set<string>()
  const turns: CapturedTurn[] = []
  const record = (
    kind: 'start' | 'send',
    externalId: string,
    prompt: string,
    images?: readonly string[],
    asker?: ConnectorAsker
  ) => turns.push({ kind, externalId, prompt, images, asker })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal seam stub for LarkBridge tests.
  const seam = {
    watch: () => () => undefined,
    linkedChat: (key: { externalId: string }) =>
      linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
    start: async (
      _host: unknown,
      key: { externalId: string },
      _deliveryId: string,
      input: { prompt: string; images?: readonly string[]; asker?: ConnectorAsker }
    ) => {
      linked.add(key.externalId)
      gone.delete(key.externalId)
      record('start', key.externalId, input.prompt, input.images, input.asker)
      return { conversation: key, initial: { outcome: 'accepted' as const } }
    },
    send: async (
      _host: unknown,
      key: { externalId: string },
      _deliveryId: string,
      msg: { text: string; images?: readonly string[]; asker?: ConnectorAsker }
    ) => {
      record('send', key.externalId, msg.text, msg.images, msg.asker)
      if (gone.has(key.externalId)) {
        linked.delete(key.externalId)
        gone.delete(key.externalId)
        return { outcome: 'refused' as const, reason: 'chat_gone' as const }
      }
      return { outcome: 'accepted' as const }
    },
    answer: async () => ({ outcome: 'accepted' as const }),
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam
  return { seam, turns, linked, gone }
}

export function makeFakeJournal() {
  const rows: JournalConnectorReplyRow[] = []
  const journal: ConnectorReplyJournal = {
    read: async () => [...rows],
    readOwed: async (account) => rows.filter((r) => r.account === account && r.fill !== undefined),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      keys.forEach((k) => {
        const idx = rows.findIndex((r) => r.account === k.account && r.deliveryId === k.deliveryId)
        if (idx !== -1) {
          rows.splice(idx, 1)
        }
      })
    }
  }
  return { journal, rows }
}

export type TopicHarnessTracker = {
  dirs: string[]
  servers: FakeLarkServer[]
  services: LarkHostService[]
}

export async function cleanupTopicHarness(tracker: TopicHarnessTracker): Promise<void> {
  for (const service of tracker.services.splice(0)) {
    service.stop()
    await service.stateStore.flush()
  }
  await Promise.all(tracker.servers.splice(0).map((s) => s.close()))
  tracker.dirs
    .splice(0)
    .forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
}

export async function createTopicHarness(
  tracker: TopicHarnessTracker,
  options: Partial<FakeLarkAppConfig> & {
    allowedGroups?: string[]
    extraMembers?: { openId: string; name: string }[]
    topicHistoryTimeoutMs?: number
    stateFile?: string
    preLinked?: string[]
  } = {}
) {
  const dir = mkdtempSync(join(tmpdir(), 'lark-topic-test-'))
  tracker.dirs.push(dir)
  const server = new FakeLarkServer()
  const chats = [
    {
      chatId: 'oc_topic_grp',
      name: 'Release Room',
      members: [
        { openId: 'ou_owner_ada', name: 'Ada' },
        { openId: 'ou_member_sam', name: 'Sam' },
        { openId: 'ou_teammate_lin', name: 'Lin' },
        ...(options.extraMembers ?? [])
      ]
    }
  ]
  const scoutCfg: FakeLarkAppConfig = {
    appId: APP_SCOUT,
    appSecret: 'sec_scout_1',
    botOpenId: 'ou_bot_scout',
    botName: 'Scout',
    chats,
    ...options,
    threadMessages: options.threadMessages ?? {}
  }
  const pipCfg: FakeLarkAppConfig = {
    appId: APP_PIP,
    appSecret: 'sec_pip_2',
    botOpenId: 'ou_bot_pip',
    botName: 'Pip',
    chats,
    threadMessages: scoutCfg.threadMessages
  }
  server.registerApp(scoutCfg)
  server.registerApp(pipCfg)
  await server.start()
  tracker.servers.push(server)

  const groupMembers = (options.allowedGroups ?? []).map((id) => ({
    id,
    name: 'Allowed Group',
    kind: 'group' as const,
    source: 'lark' as const,
    workspaceId: APP_SCOUT
  }))
  const bots: Bot[] = [
    makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      members: [
        { id: 'ou_member_sam', name: 'Sam', source: 'lark', workspaceId: APP_SCOUT },
        ...groupMembers
      ]
    }),
    makeTestBot({ id: 'bot-pip', name: 'Pip' })
  ]
  const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
  const stateStore = new LarkStateStore(options.stateFile ?? ':memory:', { persistDebounceMs: 5 })
  const fake = makeFakeSeam(options.preLinked)
  const outbox = makeFakeJournal()
  const pairs: [FakeLarkAppConfig, string][] = [
    [scoutCfg, 'bot-scout'],
    [pipCfg, 'bot-pip']
  ]
  await Promise.all(
    pairs.map(([cfg, botId]) =>
      credStore.saveApp({
        appId: cfg.appId,
        appSecret: cfg.appSecret,
        botOpenId: cfg.botOpenId,
        botName: cfg.botName,
        region: 'lark',
        botId,
        ownerOpenId: 'ou_owner_ada'
      })
    )
  )

  const service = new LarkHostService({
    userDataPath: dir,
    getBots: () => bots,
    seam: () => fake.seam,
    host: () => ({}),
    replyJournal: () => outbox.journal,
    credentialStore: credStore,
    stateStore,
    isEnabled: () => true,
    domainOverride: server.baseUrl,
    outboxRetryBaseMs: 20,
    topicHistoryTimeoutMs: options.topicHistoryTimeoutMs
  })
  tracker.services.push(service)
  await service.start()
  await server.waitForClient(APP_SCOUT)
  await server.waitForClient(APP_PIP)
  const push = (appId: string, input: Parameters<typeof topicMentionEvent>[0]) =>
    server.pushEvent(appId, 'im.message.receive_v1', topicMentionEvent(input))
  return { dir, server, service, stateStore, fake, outbox, scoutCfg, bots, credStore, push }
}
