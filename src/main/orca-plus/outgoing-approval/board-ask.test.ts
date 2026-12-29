import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boardResult, HqBoardReviewParams } from '../../../shared/rpc-contract/hq-board-params'
import type { PulseDraftInput } from '../../../shared/pulse-types'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import { DEVICE_REGISTRY_FILENAME } from '../../runtime/rpc/server/pairing/mobile-pairing-files'
import { boardPhonePaired } from '../../runtime/rpc/server/runtime-rpc-device-key-registration'
import { permissionJournal } from '../../hq-journal/hq-journal-permission'
import { PulseDb } from '../pulse/pulse-db'
import { NativeTurnRejectedError } from '../waiting-replies/deliver-waiting-reply'
import {
  isDraftSending,
  isPhoneDraftSending,
  sendPhoneDraft,
  type PhoneDraftChats
} from './phone-draft-send'
import { phonePressHolds, type PhonePaired } from './board-phone'
import { admitPhoneSend, answerBoardPhone } from './board-review'
import {
  claimHqPress,
  dropClaimedHqPresses,
  runHqCardPressOnDesktop,
  setHqDesktopSender
} from '../../hq-today/hq-request-on-desktop'
import { OutgoingApprovalGate } from './outgoing-approval-gate'
import { createPermissionCourier, type PermissionCourier } from './outgoing-permission-delivery'
import { NO_OUTGOING_APPROVAL_OPTIONS } from '../../../shared/outgoing-approval/outgoing-approval-options'

vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => null
}))

type Service = NonNullable<Parameters<typeof answerBoardPhone>[2]>
const REQUEST: PulseDraftInput = {
  kind: 'other',
  title: 'Restart the shop',
  body: 'docker compose restart web',
  target: 'chat-a',
  source: 'permission'
}
const place = () => ({ room: 'acme', project: 'store', hq: false, firm: true })

let db: PulseDb
let gate: OutgoingApprovalGate
let mac: PermissionCourier
let service: Service
let sends: string[]
let refused: boolean
/** Holds a send open until it settles. */
let busy: Promise<void> | null
let words: ReturnType<typeof vi.fn>
/** The request whose decision is on its way with a note. */
let deciding: string | null

/** A new chat that asks the text's condition as it takes it, as the chat host does. */
function draftChat(
  on: { open?: () => void; taking?: () => void; taken?: () => void; queued?: true } = {}
) {
  const log: string[] = []
  let holds: (() => boolean) | null = null
  const chats: PhoneDraftChats = {
    openIn: async () => {
      log.push('open')
      on.open?.()
      return 'chat-new'
    },
    closeUntouched: async () => log.push('closed'),
    newOperationId: () => 'op',
    onlyWhile: (_id, next) => {
      holds = next
    },
    deliver: async () => 'taken',
    state: async () => {
      on.taking?.()
      if (holds && !holds()) {
        return 'rejected'
      }
      log.push('taken')
      on.taken?.()
      return 'accepted'
    },
    withdraw: async () => on.queued === true,
    standing: async () => 'none',
    wait: async () => {}
  }
  return { chats, log }
}
const sendDraft = (
  draftId: string,
  { chats }: ReturnType<typeof draftChat>,
  paired: PhonePaired = () => true
) => sendPhoneDraft(db, paired, chats, { draftId, worktreeId: 'wt', prompt: 'p', name: 'n' })

/** Phones whose answers may no longer go. */
const unpaired = new Set<string>()

beforeEach(() => {
  unpaired.clear()
  db = new PulseDb(':memory:')
  gate = new OutgoingApprovalGate({ db: () => db, holdMs: 10 })
  sends = []
  refused = false
  busy = null
  deciding = null
  words = vi.fn(async () => undefined)
  mac = createPermissionCourier({
    pulse: () => db,
    send: async (_session, text) => {
      sends.push(text)
      await busy
      if (refused) {
        throw new NativeTurnRejectedError('rejected')
      }
    },
    state: async () => 'rejected',
    withdraw: async () => true,
    standing: async () => 'none',
    onlyWhile: () => undefined,
    phoneMay: ({ deviceId }) => !unpaired.has(deviceId),
    deciding: (id) => id === deciding,
    wait: async () => undefined
  })
  service = {
    db: () => db,
    pending: () => gate.pendingCards(),
    context: () => undefined,
    work: () => null,
    options: () => NO_OUTGOING_APPROVAL_OPTIONS,
    name: async () => {},
    review: () => false,
    decide: () => {
      throw new Error('a request is not a held message')
    },
    answer: mac.answer,
    words
  } as Service
  db.boardGrant('phone', 1, true)
  db.boardGrant('tablet', 1, true)
})
afterEach(() => db.close())

const phone = (deviceId = 'phone', over: Record<string, unknown> = {}) =>
  ({
    clientKind: 'mobile',
    callerScope: { kind: 'mobile' },
    pairedDeviceId: deviceId,
    deviceSelf: { currentBoardPhone: () => ({ deviceId, pairedAt: 1, revision: 1 }) },
    ...over
  }) as Parameters<typeof answerBoardPhone>[0]
const add = (over: Partial<PulseDraftInput> = {}) => db.addDraft({ ...REQUEST, ...over }).record.id
const call = async (request: unknown, ctx = phone()) =>
  boardResult.parse(await answerBoardPhone(ctx, HqBoardReviewParams.parse(request), service))
const look = async (draftId: string, ctx = phone()) => {
  const shown = await call({ kind: 'ask', draftId }, ctx)
  if (shown.kind !== 'preview') {
    throw new Error(`not shown: ${shown.kind}`)
  }
  return shown.preview
}
type Shown = Awaited<ReturnType<typeof look>>
const press = async ({ draftId, token, expires }: Shown, reply: unknown, ctx = phone()) =>
  (await call({ kind: 'answer', draftId, token, expires, reply }, ctx)).kind
const decisions = (id: string) => db.listDecisions({ draftId: id })
const delivery = (id: string) => decisions(id)[0]?.sentContext?.permissionDelivery
const journal = (id: string) => {
  const draft = db.getDraft(id)
  if (!draft) {
    throw new Error('no draft')
  }
  db.recordJournal(permissionJournal(draft, place, decisions(id)[0] ?? null))
}

describe("a chat's go-ahead request answered from the phone", () => {
  it('is decided once: the chat hears the owner, and nobody decides it again', async () => {
    const id = add()
    const shown = await look(id)
    expect(shown).toMatchObject({
      title: 'Restart the shop',
      body: 'docker compose restart web',
      ask: { kind: 'request', chat: true }
    })
    const second = await look(id, phone('tablet'))
    expect(await press(shown, { action: 'approve', note: 'only the web one' })).toBe('saved')
    expect(await press(shown, { action: 'approve' })).toBe('changed')
    expect(await press(second, { action: 'reject' }, phone('tablet'))).toBe('changed')
    expect(() => mac.answer(id, 'rejected', 'no')).toThrow(/already decided/)
    await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
    expect(sends).toEqual([
      "Approved by owner\nRequest: Restart the shop\nOwner's note: only the web one"
    ])
    expect(decisions(id).map((row) => row.outcome)).toEqual(['approved'])
    expect(db.decidedOnPhone(id)).toBe(true)
    expect(await call({ kind: 'ask', draftId: id })).toEqual({ kind: 'changed' })
  })

  it('decided on the Mac first, the phone changes nothing', async () => {
    const id = add()
    const shown = await look(id)
    mac.answer(id, 'rejected', 'no')
    expect(await press(shown, { action: 'approve' })).toBe('changed')
    expect(decisions(id).map((row) => row.outcome)).toEqual(['rejected'])
    expect(sends).toEqual(['no'])
  })

  it('Send again repeats the saved answer once per refusal', async () => {
    const id = add()
    refused = true
    let free = (): void => undefined
    busy = new Promise((resolve) => {
      free = resolve
    })
    expect(await press(await look(id), { action: 'reject', note: 'at night' })).toBe('saved')
    expect(await call({ kind: 'ask', draftId: id })).toEqual({ kind: 'changed' })
    free()
    await vi.waitFor(() => expect(delivery(id)).toBe('failed'))

    const again = await look(id)
    expect(again.ask).toEqual({ kind: 'again', chat: true, given: 'rejected' })
    expect(await press(again, { action: 'approve' })).toBe('changed')
    expect(await press(again, { action: 'again' })).toBe('saved')
    expect(await press(again, { action: 'again' })).toBe('changed')
    await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
    // The pass of the first refusal is not one for the second.
    expect(await press(again, { action: 'again' })).toBe('changed')

    refused = false
    const stale = await look(id)
    mac.answer(id, 'again', '')
    expect(await press(stale, { action: 'again' })).toBe('changed')
    await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
    expect(sends).toEqual(Array(3).fill('Rejected by owner: at night\nRequest: Restart the shop'))
    expect(decisions(id)).toHaveLength(1)
    expect(await call({ kind: 'ask', draftId: id })).toEqual({ kind: 'changed' })
  })

  it('Send again from a phone unpaired since: not sent, and the next look says why', async () => {
    const id = add()
    refused = true
    expect(await press(await look(id), { action: 'approve' })).toBe('saved')
    await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
    refused = false
    const again = await look(id)
    expect(again.body).toBe(
      'Answer from the phone:\nApproved by owner\nRequest: Restart the shop\n\ndocker compose restart web'
    )
    unpaired.add('phone')
    expect(await press(again, { action: 'again' })).toBe('saved')
    await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
    expect(sends).toHaveLength(1)
    const next = await look(id, phone('tablet'))
    expect(next.body).toMatch(
      /^Your decision is saved.*did not get it\.\n\nAnswer from the phone:.*docker compose/s
    )
    expect(await press(next, { action: 'again' }, phone('tablet'))).toBe('saved')
    await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
    expect(sends).toHaveLength(2)
  })

  it('without the switch, revoked, or not the owner’s own phone: nothing is shown or decided', async () => {
    const id = add()
    const shown = await look(id)
    const strangers = [
      phone('other'),
      phone('phone', { pairedDeviceParentId: 'x' }),
      phone('phone', { callerScope: { kind: 'mobile', delegated: true } }),
      phone('phone', { clientKind: 'desktop' })
    ]
    for (const ctx of strangers) {
      expect(await call({ kind: 'ask', draftId: id }, ctx)).toEqual({ kind: 'denied' })
      expect(await press(shown, { action: 'approve' }, ctx)).toBe('denied')
    }
    expect(await press(shown, { action: 'approve' }, phone('tablet'))).toBe('changed')
    db.boardGrant('phone', 1, false)
    expect(await press(shown, { action: 'approve' })).toBe('denied')
    db.boardGrant('phone', 1, true)
    expect(await press(shown, { action: 'approve' })).toBe('changed')
    expect(db.getDraft(id)?.status).toBe('pending')
    expect(sends).toEqual([])
  })

  it('a pass is for one request, one kind of answer and three minutes', async () => {
    const id = add()
    const shown = await look(id)
    expect(await press({ ...shown, draftId: add({ title: 'Other' }) }, { action: 'approve' })).toBe(
      'changed'
    )
    expect(await press(shown, { action: 'again' })).toBe('changed')
    expect(await press(shown, { action: 'drop' })).toBe('changed')
    expect(await press({ ...shown, expires: shown.expires + 1 }, { action: 'approve' })).toBe(
      'changed'
    )
    vi.useFakeTimers({ now: shown.expires, toFake: ['Date'] })
    try {
      expect(await press(shown, { action: 'approve' })).toBe('changed')
    } finally {
      vi.useRealTimers()
    }
    expect(db.getDraft(id)?.status).toBe('pending')
  })

  it('a held message is not reachable as a request', async () => {
    const held = gate.submit({
      agent: 'claude',
      paneKey: null,
      agentSessionId: 'chat-a',
      hook: {
        session_id: 's1',
        cwd: '/p/acme',
        hook_event_name: 'PreToolUse',
        tool_name: 'mcp__claude_ai_Slack__slack_send_message',
        tool_use_id: 'one',
        tool_input: { channel_id: 'C0AAAAAAAAA', message: 'Ready.' }
      }
    })
    if (held.state !== 'pending') {
      throw new Error('not held')
    }
    expect(await call({ kind: 'ask', draftId: held.id })).toEqual({
      kind: 'changed',
      why: 'mac-only'
    })
    const pass = { ...(await look(add())), draftId: held.id }
    expect(await press(pass, { action: 'approve' })).toBe('changed')
    expect(gate.pending()).toHaveLength(1)
  })

  it('a request no chat made: a note goes to a chat first, a plain answer is only saved', async () => {
    const id = add({ target: null })
    journal(id)
    const entryId = db.listJournal({ kind: 'approve.request' })[0]?.id
    const shown = await look(id)
    expect(shown.ask).toEqual({ kind: 'request', chat: false })
    words.mockRejectedValueOnce(new Error('Not delivered: The chat refused the message.'))
    await expect(press(shown, { action: 'approve', note: 'at night' })).rejects.toThrow(
      'Not delivered'
    )
    expect(words).toHaveBeenCalledWith({
      entryId,
      text: 'at night',
      outcome: 'approved',
      phone: expect.objectContaining({ deviceId: 'phone', pairedAt: 1 }),
      queued: expect.any(Function)
    })
    // As the journal keeps it over a restart.
    const saved = JSON.parse(JSON.stringify(words.mock.calls[0][0].phone))
    const holds = (): boolean => phonePressHolds(db, saved, id, () => true)
    expect(holds()).toBe(true)
    db.boardGrant('phone', 1, false)
    expect(holds()).toBe(false)
    db.boardGrant('phone', 1, true)
    expect(holds()).toBe(false)
    expect(db.getDraft(id)?.status).toBe('pending')
    expect(await press(await look(id), { action: 'reject' })).toBe('saved')
    expect(words).toHaveBeenCalledTimes(1)
    expect(db.getDraft(id)?.status).toBe('rejected')
    expect(sends).toEqual([])
  })

  it('while a decision travels with its note, neither the phone nor the Mac takes another', async () => {
    const id = add({ target: null })
    const shown = await look(id)
    deciding = id
    await expect(press(shown, { action: 'reject' })).rejects.toThrow('still on its way')
    expect(() => mac.answer(id, 'rejected', '')).toThrow('still on its way')
    expect(db.getDraft(id)?.status).toBe('pending')
  })

  it('a note with no card to carry it is refused, not lost', async () => {
    const id = add({ target: null })
    await expect(press(await look(id), { action: 'approve', note: 'at night' })).rejects.toThrow()
    expect(db.getDraft(id)?.status).toBe('pending')
  })

  it("an agent's own draft can only be dropped", async () => {
    const id = add({ kind: 'message', target: '#acme', source: 'agent', title: null })
    const shown = await look(id)
    expect(shown).toMatchObject({ title: 'message → #acme', ask: { kind: 'draft', chat: false } })
    expect(await press(shown, { action: 'approve' })).toBe('changed')
    expect(await press(shown, { action: 'drop' })).toBe('saved')
    expect(await press(shown, { action: 'drop' })).toBe('changed')
    expect(decisions(id).map((row) => row.outcome)).toEqual(['rejected'])
    expect(sends).toEqual([])
  })

  it('«Send via HQ» needs the switch and a pass for exactly this text', async () => {
    const own = { kind: 'message', target: '#acme', source: 'agent', title: null } as const
    const id = add(own)
    const shown = await look(id)
    const send = (over: object = {}, ctx = phone()) =>
      admitPhoneSend(ctx, { ...shown, ...over }, service)
    expect(send()).toMatchObject({ ok: true, title: 'message → #acme', body: shown.body })
    const changed = { ok: false, error: expect.stringMatching(/Nothing was sent/) }
    expect(send({ token: '0'.repeat(64) })).toEqual(changed)
    expect(send({ expires: shown.expires + 1 })).toEqual(changed)
    // A pass for one draft or phone opens no other, and a request is not a draft to send.
    expect(send({ draftId: add({ ...own, body: 'Other' }) })).toEqual(changed)
    expect(send({}, phone('tablet'))).toEqual(changed)
    expect(admitPhoneSend(phone(), await look(add()), service)).toEqual(changed)
    expect(send({}, phone('stranger'))).toEqual({
      ok: false,
      error: expect.stringMatching(/Allow Feed approvals/)
    })
    vi.useFakeTimers({ now: shown.expires + 1 })
    try {
      expect(send()).toEqual(changed)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a draft an HQ chat is being handed cannot be dropped meanwhile', async () => {
    const id = add({ kind: 'message', target: '#acme', source: 'agent', title: null })
    const shown = await look(id)
    setHqDesktopSender(() => true)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const act = { act: 'send', draftId: id, title: shown.title, body: shown.body } as const
      const sending = runHqCardPressOnDesktop('journal:1', act, () => true)
      expect(await press(shown, { action: 'drop' })).toBe('changed')
      await vi.advanceTimersByTimeAsync(5_000)
      expect((await sending).ok).toBe(false)
      expect(await press(shown, { action: 'drop' })).toBe('saved')
    } finally {
      vi.useRealTimers()
      setHqDesktopSender(null)
    }
  })

  it('«Send via HQ» needs the permission it was pressed with until the text is handed over', async () => {
    setHqDesktopSender(() => true)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const pressed = async () => {
      const id = add({ kind: 'message', target: '#acme', source: 'agent', title: null })
      const admitted = admitPhoneSend(phone(), await look(id), service)
      if (!admitted.ok) {
        throw new Error(admitted.error)
      }
      const { title, body } = admitted
      void runHqCardPressOnDesktop(
        `journal:${id}`,
        { act: 'send', draftId: id, title, body },
        () => true,
        admitted.phone
      )
      return id
    }
    try {
      const sent = await pressed()
      const chat = draftChat()
      expect(await sendDraft(sent, chat)).toEqual({ ok: true })
      expect(chat.log).toEqual(['open', 'taken'])
      expect([db.getDraft(sent)?.status, db.decidedOnPhone(sent)]).toEqual(['approved', true])
      expect((await sendDraft(sent, chat)).ok).toBe(false)

      // Revoked while the new chat starts, or as it takes the text: it gets nothing and does not stay.
      for (const at of ['open', 'taking'] as const) {
        const early = await pressed()
        const empty = draftChat({ [at]: () => db.boardGrant('phone', 1, false) })
        expect(await sendDraft(early, empty)).toMatchObject({
          ok: false,
          message: expect.stringMatching(/permission changed. Nothing was sent/)
        })
        expect(empty.log).toEqual(['open', 'closed'])
        expect(db.getDraft(early)?.status).toBe('pending')
        db.boardGrant('phone', 1, true)
        // Permission given anew is another one.
        expect((await sendDraft(early, empty)).ok).toBe(false)
      }

      // The window reloaded and let the card go: he may send it from the Mac, so this text must not come too.
      setHqDesktopSender((_channel, sent) => claimHqPress((sent as { id: string }).id))
      const reloaded = await pressed()
      setHqDesktopSender(() => true)
      const locks: boolean[] = []
      const dropped = draftChat({
        taking: () => {
          dropClaimedHqPresses()
          locks.push(isPhoneDraftSending(reloaded), isDraftSending(reloaded))
        }
      })
      expect((await sendDraft(reloaded, dropped)).ok).toBe(false)
      expect(dropped.log).toEqual(['open', 'closed'])
      expect(db.getDraft(reloaded)?.status).toBe('pending')
      expect([...locks, isDraftSending(reloaded)]).toEqual([true, true, false])

      // A queue outlives a restart, and the phone's permission is not asked there.
      const behind = await pressed()
      const busy = draftChat({ queued: true })
      expect((await sendDraft(behind, busy)).ok).toBe(false)
      expect(busy.log).toEqual(['open', 'closed'])
      expect(db.getDraft(behind)?.status).toBe('pending')

      // Revoked once the chat has the text: left pending, the draft would be sent a second time.
      const handed = await pressed()
      const late = draftChat({ taken: () => db.boardGrant('phone', 1, false) })
      expect(await sendDraft(handed, late)).toEqual({ ok: true })
      expect(late.log).toEqual(['open', 'taken'])
      expect([db.getDraft(handed)?.status, db.decidedOnPhone(handed)]).toEqual(['approved', false])

      const idle = add({ kind: 'message', target: '#acme', source: 'agent', title: null })
      expect((await sendDraft(idle, draftChat())).ok).toBe(false)
      expect(db.getDraft(idle)?.status).toBe('pending')
    } finally {
      await vi.advanceTimersByTimeAsync(5_000)
      vi.useRealTimers()
      setHqDesktopSender(null)
    }
  })

  // Codex 28.12: only the Feed switch was asked, and unpairing a phone leaves that switch as it was.
  it('a press that waited does nothing once its phone is unpaired, over a restart too', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-board-phone-'))
    setHqDesktopSender(() => true)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let registry: DeviceRegistry | null = new DeviceRegistry(dir)
      const pair = () => {
        const { deviceId } = registry!.addDevice('phone', 'mobile')
        registry!.updateLastSeen(deviceId)
        const { pairedAt } = registry!.getDevice(deviceId)!
        db.boardGrant(deviceId, pairedAt, true)
        return { deviceId, pairedAt }
      }
      const { deviceId, pairedAt } = pair()
      const paired = (id: string, at: number) => boardPhonePaired(registry, id, at)
      const ctx = phone(deviceId, {
        deviceSelf: { currentBoardPhone: () => ({ deviceId, pairedAt, revision: 0 }) }
      })
      const pressed = async () => {
        const id = add({ kind: 'message', target: '#acme', source: 'agent', title: null })
        const admitted = admitPhoneSend(ctx, await look(id, ctx), service)
        if (!admitted.ok) {
          throw new Error(admitted.error)
        }
        const { title, body } = admitted
        void runHqCardPressOnDesktop(
          `journal:${id}`,
          { act: 'send', draftId: id, title, body },
          () => true,
          admitted.phone
        )
        return id
      }
      const noted = add({ target: null })
      journal(noted)
      await press(await look(noted, ctx), { action: 'approve', note: 'at night' }, ctx)
      const saved = JSON.parse(JSON.stringify(words.mock.calls[0][0].phone))
      const holds = (): boolean => phonePressHolds(db, saved, noted, paired)

      expect(holds()).toBe(true)
      registry = new DeviceRegistry(dir)
      expect(holds()).toBe(true)
      expect(paired(deviceId, pairedAt + 1)).toBe(false)

      const waiting = await pressed()
      const chat = draftChat({ taking: () => registry!.removeDevice(deviceId) })
      expect((await sendDraft(waiting, chat, paired)).ok).toBe(false)
      expect(chat.log).toEqual(['open', 'closed'])
      expect(db.boardGrant(deviceId, pairedAt)).not.toBeNull()
      expect(holds()).toBe(false)

      pair()
      const again = async () => (await sendDraft(waiting, draftChat(), paired)).ok
      expect([await again(), holds()]).toEqual([false, false])
      registry = new DeviceRegistry(dir)
      expect([await again(), holds()]).toEqual([false, false])
      expect(db.getDraft(waiting)?.status).toBe('pending')
    } finally {
      await vi.advanceTimersByTimeAsync(5_000)
      vi.useRealTimers()
      setHqDesktopSender(null)
      removeTreeSync(dir)
    }
  })

  it('counts no phone as paired while the list of pairings cannot be read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-board-phone-'))
    try {
      const { deviceId } = new DeviceRegistry(dir).addDevice('phone', 'mobile')
      const registry = new DeviceRegistry(dir)
      registry.updateLastSeen(deviceId)
      const { pairedAt } = registry.getDevice(deviceId)!
      expect(boardPhonePaired(registry, deviceId, pairedAt)).toBe(true)
      expect(boardPhonePaired(null, deviceId, pairedAt)).toBe(false)
      writeFileSync(join(dir, DEVICE_REGISTRY_FILENAME), '{')
      expect(boardPhonePaired(new DeviceRegistry(dir), deviceId, pairedAt)).toBe(false)
    } finally {
      removeTreeSync(dir)
    }
  })
})
