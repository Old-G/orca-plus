import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  claimHqPress,
  dropClaimedHqPresses,
  setHqDesktopSender
} from '../../../hq-today/hq-request-on-desktop'
import {
  provideHqCardParts,
  provideHqCardToProject
} from '../../../hq-today/hq-card-to-project-registry'
import { provideHqOwnerWords } from '../../../hq-journal/hq-owner-words-registry'
import { provideHqThreads, type HqThreads } from '../../../hq-journal/hq-journal-threads'
import type { HqOwnerWords } from '../../../hq-journal/hq-owner-words-types'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { noClientBrowserPages } from '../testing/no-client-browser-pages.test-fixtures'
import { DECLARED_RPC_CALLERS } from '../callers/declared-rpc-callers.generated'
import { RpcDispatcher } from '../dispatcher'
import { PairedDeviceContexts } from '../server/paired-device-contexts'
import { DeviceRegistry } from '../server/pairing/device-registry'
import { phonePaired } from '../server/runtime-rpc-device-key-registration'
import { HQ_CARD_PARTS_METHODS } from './hq-card-parts'
import { HQ_CARD_TO_PROJECT_METHODS } from './hq-card-to-project'
import { HQ_JOB_METHODS } from './hq-jobs'
import { HQ_JOURNAL_METHODS } from './hq-journal'
import { HQ_PLUS_PHONE_METHODS } from './hq-plus-phone'
import { HQ_PROJECTS_METHODS } from './hq-projects'

// Custom build (hq-phone-press): what a phone presses may run later than the press, in the Mac's window or
// a busy chat. A phone unpaired in between must not get its press run, whichever button it was.

type Pressed = { answer: Promise<unknown>; ran: () => boolean }
type Path = { params: Record<string, unknown>; run: (answer: Promise<unknown>) => Pressed }

let sent: string[] = []
const inWindow = (answer: Promise<unknown>): Pressed => ({
  answer,
  ran: () => claimHqPress(sent[0])
})
let words: HqOwnerWords[] = []
/** What the send of a card asks as a project's lead takes it. */
let cardHolds: (() => boolean)[] = []
const toLead = (answer: Promise<unknown>): Pressed => ({ answer, ran: () => cardHolds[0]() })

const WAITS: Record<string, Path[]> = {
  'hqProjects.askHqOnDesktop': [{ params: { text: 'How is it going?' }, run: inWindow }],
  'hqProjects.runRequestOnDesktop': [{ params: { id: 'C1:1', action: 'do' }, run: inWindow }],
  'hqProjects.runBellActionOnDesktop': [
    { params: { itemId: 'i1', actionId: 'done' }, run: inWindow },
    { params: { itemId: 'i1', actionId: 'to-chat' }, run: inWindow }
  ],
  'hqProjects.reportDecisionsOnDesktop': [
    { params: { path: 'updates/x.md', text: '1 yes' }, run: inWindow }
  ],
  'hqProjects.pressCardOnDesktop': [
    { params: { press: 'to-chat', card: 'job:1' }, run: inWindow },
    { params: { press: 'fix-now', card: 'job:1' }, run: inWindow }
  ],
  'hq.sendCardToProject': [{ params: { slug: 'store', id: 'i1', refId: 'r1' }, run: toLead }],
  'hq.sendCardToProjects': [
    { params: { slugs: ['store', 'exporter'], id: 'i1', refId: 'r1' }, run: toLead }
  ],
  // Whether the chat then asks: hq-phone-send.test.ts.
  'chat.send': [{ params: { address: 'acme-api/payouts', text: 'Go on' }, run: toLead }],
  'hq.jobReply': [
    {
      params: { entryId: 'e1', text: 'Look into it' },
      run: (answer) => ({
        answer,
        ran: () => {
          const { phone } = words[0]
          return !!phone && phonePaired(registry, phone.deviceId, phone.pairedAt)
        }
      })
    }
  ]
}

/** Waits too, and is checked by its own test: board-ask.test.ts. */
const ELSEWHERE = ['hq.boardReview']

/** Reads, or is done by the time the phone hears back. */
const AT_ONCE =
  `hq.askSeen hq.cardParts hq.conversationDone hq.conversationNotInWork hq.conversationProject
  hq.conversationToWork hq.conversationUnsent hq.feed hq.leaveCardPart hq.liveChat hq.ogeHints hq.ownerAsks
  hq.projectLeadStates hq.showAsks hq.skipOwner hq.stoppedSeen hq.workDone hq.workReturn hq.workStages
  hqProjects.chatList hqProjects.createVoiceTask hqProjects.draftClickUpReply hqProjects.list
  hqProjects.markPinnedSeen hqProjects.people hqProjects.person hqProjects.pinnedCounts
  hqProjects.rejectSlackDraft hqProjects.reports hqProjects.restoreSlackDraft hqProjects.runsPage
  hqProjects.saveIdea hqProjects.sendClickUpReply hqProjects.settings hqProjects.shownChats
  hqProjects.slackDrafts hqProjects.spaces hqProjects.voiceRewrite hqProjects.wikiPage hqProjects.wikiTree
  pulse.addWaiting pulse.closeWaiting pulse.feed pulse.listInbox pulse.markInboxDone pulse.markInboxRead
  pulse.snapshot pulse.upsertPerson`.split(/\s+/)

let dir: string
let registry: DeviceRegistry
let phone: { deviceId: string; pairedAt: number }

/** As the server makes it for a phone's call: the press carries what this gives it. */
function contextOfPhone() {
  const host = { identity: { deviceRegistry: registry }, serverRelay: { hostCatalog: null } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with no socket contextFor reads only these two.
  const contexts = new PairedDeviceContexts(
    host as unknown as ConstructorParameters<typeof PairedDeviceContexts>[0]
  )
  return contexts.contextFor(registry.getDevice(phone.deviceId)!, undefined, undefined)
}

function press(method: string, params: unknown): Promise<unknown> {
  const host = {
    parts: {
      events: { subscriptions: { getRegistrationVersion: () => 0 } },
      host: { getRuntimeId: () => 'runtime-test' },
      browser: noClientBrowserPages
    },
    pulseListInbox: () => [],
    pulseGetInboxItem: (id: string) => ({ id, kind: 'hq-job' })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only the members above.
  const runtime = host as unknown as OrcaRuntimeService
  const methods = [
    ...HQ_PLUS_PHONE_METHODS,
    ...HQ_PROJECTS_METHODS,
    ...HQ_JOB_METHODS,
    ...HQ_JOURNAL_METHODS,
    ...HQ_CARD_TO_PROJECT_METHODS,
    ...HQ_CARD_PARTS_METHODS
  ]
  return new RpcDispatcher({ runtime, methods }).dispatch(
    { id: randomUUID(), authToken: '', method, params },
    {
      caller: { kind: 'paired-device', deviceId: phone.deviceId },
      clientKind: 'mobile',
      ...contextOfPhone()
    }
  )
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'phone-press-'))
  registry = new DeviceRegistry(dir)
  const { deviceId, pairedAt } = registry.addDevice('Phone', 'mobile')
  phone = { deviceId, pairedAt }
  sent = []
  words = []
  cardHolds = []
  const send = (_to: unknown, _chosen: unknown, holds: () => boolean) => {
    cardHolds.push(holds)
    return new Promise<never>(() => {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat.send calls only this member.
  provideHqThreads({
    send: (_caller: unknown, message: Parameters<HqThreads['send']>[1]) =>
      send(null, null, message.phonePaired!)
  } as unknown as HqThreads)
  provideHqCardToProject({ send, states: async () => [] })
  provideHqCardParts({ send, check: async () => null, leave: async () => null })
  setHqDesktopSender((_channel, payload) => {
    const of = Object(payload)
    sent.push(String(Reflect.get(of, 'pressId') ?? Reflect.get(of, 'id')))
    return true
  })
  provideHqOwnerWords({
    answer: (asked) => {
      words.push(asked)
      asked.queued?.()
      return new Promise(() => {})
    },
    deciding: () => false,
    resume: () => {}
  })
})
afterEach(() => {
  dropClaimedHqPresses()
  setHqDesktopSender(null)
  provideHqOwnerWords(null)
  provideHqThreads(null)
  provideHqCardToProject(null)
  provideHqCardParts(null)
  rmSync(dir, { recursive: true, force: true })
})

it('every HQ method a phone may call says whether its press waits', () => {
  const open = Object.entries(DECLARED_RPC_CALLERS).flatMap(([name, { phone: may }]) =>
    may !== 'refused' && /^(hq|hqProjects|pulse|chat)\./.test(name) ? [name] : []
  )
  expect(open.toSorted()).toEqual([...Object.keys(WAITS), ...ELSEWHERE, ...AT_ONCE].toSorted())
})

describe.each(
  Object.entries(WAITS).flatMap(([method, paths]) => paths.map((path) => ({ method, ...path })))
)('$method $params', ({ method, params, run }) => {
  const start = async () => {
    const pressed = run(press(method, params))
    await vi.waitFor(() => expect(sent.length + words.length + cardHolds.length).toBe(1))
    return pressed
  }

  it('runs for a phone still paired', async () => {
    const { ran } = await start()
    expect(ran()).toBe(true)
  })

  it('does not run once the phone is unpaired', async () => {
    const { ran } = await start()
    expect(registry.removeDevice(phone.deviceId)).toBeTruthy()
    expect(ran()).toBe(false)
  })
})

it('says nothing was done when the phone is unpaired before the window takes its press', async () => {
  const answer = press('hqProjects.pressCardOnDesktop', { press: 'fix-now', card: 'job:1' })
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  registry.removeDevice(phone.deviceId)
  claimHqPress(sent[0])
  expect(await answer).toMatchObject({
    result: { ok: false, error: expect.stringMatching(/no longer paired.*Nothing was done/) }
  })
})

it('a phone paired anew does not bring back the press of its earlier pairing', () => {
  expect(phonePaired(registry, phone.deviceId, phone.pairedAt)).toBe(true)
  expect(phonePaired(registry, phone.deviceId, phone.pairedAt + 1)).toBe(false)
})
