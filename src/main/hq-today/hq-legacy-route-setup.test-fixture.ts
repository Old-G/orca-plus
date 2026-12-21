import { afterEach } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqWaitingReplyBellItems } from '../../shared/hq-waiting-reply-bell'
import { slackRequestBellItem } from '../../shared/hq-slack-request-bell'
import { composeWorktreeId } from '../../shared/worktree/id'
import { bindIncomingHold } from './hq-incoming-hold'
import { legacyChoice } from './hq-legacy-route'
import { capture } from './hq-legacy-route-host.test-fixture'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'

export let db: PulseDb
let manual = false
export const setManual = (value: boolean) => {
  manual = value
}
afterEach(() => {
  db?.close()
  bindIncomingHold(undefined)
  capture.launched.length = 0
  capture.limited.length = 0
  capture.committed.length = 0
  capture.operations.length = 0
  capture.sessions.length = 0
  capture.refuse = false
  capture.discarded.length = 0
  capture.checkpoint = () => {}
  capture.receipt = null
  capture.sent = null
  capture.settlement = 'accepted'
  capture.folder = 'local'
  manual = false
})

export function setup(scout = false, noAsker = false) {
  db = new PulseDb(':memory:')
  bindIncomingHold({
    active: () => manual,
    held: db.intake.reviews.held,
    item: db.intake.reviews.item
  })
  capture.worktree = composeWorktreeId('repo', '/fixture')
  const asked = db.addWaiting({
    direction: 'on-them',
    title: 'Ready?',
    source: 'slack',
    sourceRef: 'slack:C000001:1799999999.000000',
    ...(!noAsker ? { agentSessionId: 'asker' } : {})
  })
  const wait = db.recordWaitingReply(asked.id, {
    text: 'Reviewer: Ready',
    author: 'Reviewer',
    authorId: 'U000002',
    ts: '1800000001.000000',
    link: 'https://example.slack.com/archives/C000001/p1800000001000000?thread_ts=1799999999.000000'
  })!
  const input = scout
    ? slackRequestBellItem(
        {
          id: 'D000002:1800000001.000000',
          channelName: 'dm',
          author: 'Reviewer',
          permalink: 'https://example.slack.com/archives/D000002/p1800000001000000',
          quote: 'Ready',
          title: 'Task',
          description: '',
          foundAt: ''
        },
        null
      )
    : hqWaitingReplyBellItems([wait], () => null)[0]
  const item = db.addInboxItem(input).record
  const runtime = {
    pulseIntake: () => db.intake,
    pulseRouter: () => db.router,
    parts: {
      catalog: {
        resolveManagedFolderWorkspace: () => ({
          hostId: capture.folder,
          connectionId: null,
          workspace: { id: 'root', folderPath: '/workspace', projectGroupId: 'group' }
        })
      }
    },
    pulseListWaitings: (filter: Parameters<PulseDb['listWaitings']>[0]) => db.listWaitings(filter),
    pulseListInbox: (includeDone: boolean, options: object) =>
      db.listInbox({ includeDone, ...options })
  } as unknown as OrcaRuntimeService
  const store = {
    getRepo: () => ({ id: 'repo', kind: 'git', path: '/fixture' }),
    getSettings: () => ({ nativeChatSessionOptions: { claude: { model: 'sonnet' } } })
  } as unknown as Store
  const current = legacyChoice(runtime, { id: item.id, refId: item.refId })
  if (!current || !current()) {
    throw new Error('Expected an available legacy card')
  }
  const enable = () => {
    manual = true
    db.intake.reviews.initialize()
  }
  return { runtime, store, current, item, enable }
}
