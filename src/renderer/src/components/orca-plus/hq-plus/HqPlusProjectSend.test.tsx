// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HQ_INCOMING_REVIEW_ACTION } from '../../../../../shared/hq-incoming-review'
import {
  HQ_WORDS_NOT_SENT,
  hqSendToProjectStop,
  type HqCardParts,
  type HqSendToProjectsResult,
  type HqProjectLeadState,
  type HqProjectSelection,
  type HqSendToProjectResult
} from '../../../../../shared/hq-send-to-project'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'

const toasts = vi.hoisted(() => ({
  custom: vi.fn(),
  warning: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
  loading: vi.fn(() => 'loading')
}))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), toasts) }))

import { hqInboxCardId, isHqCardSettling, refuseSecondHqAnswer } from './hq-card-settling'
import { HqPlusRouterCardView } from './HqPlusRouterCard'
import { showHqIntakeCard } from '../pulse-bell/hq-intake-toasts'
import { useAppStore } from '@/store'

const AT = 1_800_000_000_000
const project = (slug: string) => ({ slug, name: slug.toUpperCase(), repoId: slug, share: 0.5 })
const base = {
  channel: 'D100',
  ts: '1800000000.000100',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
  text: 'Can you check the label?',
  links: [],
  files: [],
  permalink: null,
  at: AT,
  repoId: null,
  project: 'Acme',
  summary: '',
  route: {
    target: 'chat-ann',
    targetTitle: 'Label chat',
    repoId: null,
    project: 'Acme',
    level: 'worker',
    how: 'model',
    why: 'same subject',
    auto: false,
    alternatives: [{ sessionId: 'chat-2', title: 'Second chat', repoId: null, share: 0.2 }],
    confidence: 0.6,
    model: 'model',
    projects: [project('acme'), project('store'), project('docs')]
  }
} as unknown as HqIntake

let cards = 0
let id = ''
const itemOf = (intake: HqIntake, over: Partial<PulseInboxItem> = {}): PulseInboxItem => {
  const bell = hqIntakeBellItem(intake)
  return {
    id,
    kind: HQ_INTAKE_KIND,
    title: bell.title,
    body: bell.body ?? null,
    urgency: 'normal',
    refKind: null,
    refId: bell.refId ?? null,
    actions: [],
    dedupeKey: null,
    createdAt: AT,
    readAt: null,
    doneAt: null,
    doneAction: null,
    ...over
  }
}

const sendIntakeToProject =
  vi.fn<(slug: string, chosen: HqProjectSelection) => Promise<HqSendToProjectResult>>()
const sendIntakeToProjects =
  vi.fn<(slugs: readonly string[], chosen: HqProjectSelection) => Promise<HqSendToProjectsResult>>()
const intakeCardParts = vi.fn<() => Promise<HqCardParts | null>>()
const projectLeadStates = vi.fn<(slugs: readonly string[]) => Promise<HqProjectLeadState[]>>()
const sendToChat = vi.fn(async (_chat: string, _prompt: string) => ({ ok: true as const }))
const writeClipboardText = vi.fn(async () => undefined)
const closeIntake = vi.fn(async () => undefined)
let pulseBell: Record<string, unknown>

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  id = `card-${(cards += 1)}`
  sendIntakeToProject.mockReset()
  sendIntakeToProjects.mockReset()
  intakeCardParts.mockReset().mockResolvedValue(null)
  projectLeadStates
    .mockReset()
    .mockImplementation(async (slugs) => slugs.map((slug) => ({ slug, state: 'new' })))
  pulseBell = {
    sendIntakeToProject,
    sendIntakeToProjects,
    intakeCardParts,
    projectLeadStates,
    sendToChat,
    closeIntake,
    intakeThread: vi.fn(async () => null),
    list: vi.fn(async () => [])
  }
  Reflect.set(window, 'api', {
    pulseBell,
    ui: { writeClipboardText },
    hqProjects: {
      list: async () => ({
        ok: true,
        pages: [
          { slug: 'zoo', repoId: 'zoo' },
          { slug: 'bakery', repoId: 'bakery' },
          { slug: 'hq', repoId: 'hq' }
        ]
      })
    }
  })
})
afterEach(() => {
  cleanup()
  useAppStore.setState({ unifiedTabsByWorktree: {}, repos: [], settings: null })
  vi.useRealTimers()
})

const flush = (ms = 0): Promise<void> =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const show = async (extra: Partial<HqIntake> = {}, over?: Partial<PulseInboxItem>) => {
  const intake = { ...base, ...extra } as HqIntake
  render(
    <HqPlusRouterCardView card={{ item: itemOf(intake, over), intake }} now={AT} onTake={vi.fn()} />
  )
  await flush()
}
const drawPopup = async () => {
  const draw = toasts.custom.mock.calls.at(-1)![0] as () => React.JSX.Element
  render(draw())
  await flush()
}
const showPopup = async (extra: Partial<HqIntake> = {}, over?: Partial<PulseInboxItem>) => {
  showHqIntakeCard(itemOf({ ...base, ...extra } as HqIntake, over))
  await drawPopup()
}
const writeNote = (value: string): void =>
  void fireEvent.change(screen.getByLabelText('Note for the chat'), { target: { value } })
const button = (name: string | RegExp) => screen.queryByRole('button', { name })
const press = (name: string): void => void fireEvent.click(screen.getByRole('button', { name }))
const taken = { project: 'acme', sessionId: 'lead-1', started: false }
const severalLeads: HqSendToProjectResult = {
  state: 'refused',
  reason: 'several-leads',
  error: 'Several leads.',
  leads: [
    { sessionId: 'lead-a', name: 'acme/lead-a' },
    { sessionId: 'lead-b', name: 'acme/lead-b' }
  ]
}
const withRepo = {
  repoId: 'acme',
  route: { ...base.route!, repoId: 'acme' }
} as Partial<HqIntake>
const waiting: HqSendToProjectResult = { state: 'waiting', project: 'acme', note: 'On its way.' }

it('marks made on other words are gone once the message changes, and stay under a new badge', async () => {
  const view = (extra: Partial<HqIntake>) => {
    const intake = { ...base, ...extra } as HqIntake
    return (
      <HqPlusRouterCardView card={{ item: itemOf(intake), intake }} now={AT} onTake={vi.fn()} />
    )
  }
  const { rerender } = render(view({}))
  await flush()
  press('several…')
  press('→ ACME')
  press('→ DOCS')
  rerender(view({ byHand: true }))
  await flush()
  expect(button('Send to 2 projects')).toBeTruthy()
  rerender(view({ text: 'Another request entirely' }))
  await flush()
  expect(button('Send to 2 projects')).toBeNull()
  expect(button('several…')?.getAttribute('aria-pressed')).toBe('false')
})

describe.each([
  ['the card', show],
  ['the popup', showPopup]
])('projects on %s', (_name, open) => {
  it('offers its projects and no chat hints; «Other chat» or the chat form stays', async () => {
    await open(withRepo)
    expect(button('→ ACME')).toBeTruthy()
    expect(button('→ STORE')).toBeTruthy()
    expect(button('→ DOCS')).toBeTruthy()
    expect(button('other…')).toBeTruthy()
    expect(button('Second chat')).toBeNull()
    expect(button(/^New chat in/)).toBeNull()
    expect(
      open === show ? button('Other chat…') : screen.getByLabelText('Note for the chat')
    ).toBeTruthy()
  })

  it('a card with one project has no way to several and sends as before', async () => {
    sendIntakeToProject.mockResolvedValue({ state: 'sent', ...taken })
    await open({ route: { ...base.route!, projects: [project('acme')] } } as Partial<HqIntake>)
    expect(button('several…')).toBeNull()
    press('→ ACME')
    await flush()
    expect(sendIntakeToProject).toHaveBeenCalledOnce()
    expect(sendIntakeToProjects).not.toHaveBeenCalled()
  })

  it('several marked projects go with one press, and nothing goes while he marks', async () => {
    sendIntakeToProjects.mockResolvedValue({ state: 'sent' })
    await open()
    press('several…')
    press('→ ACME')
    expect(screen.getByRole('button', { name: 'Send to projects' })).toHaveProperty(
      'disabled',
      true
    )
    press('→ DOCS')
    expect(sendIntakeToProject).not.toHaveBeenCalled()
    press('Send to 2 projects')
    await flush()
    expect(sendIntakeToProjects).toHaveBeenCalledOnce()
    expect(sendIntakeToProjects.mock.calls[0][0]).toEqual(['acme', 'docs'])
    expect(sendIntakeToProject).not.toHaveBeenCalled()
  })

  it('a card in part sent says who has it and sends again only to the one without', async () => {
    intakeCardParts.mockResolvedValue({
      state: 'parts',
      parts: [
        { slug: 'acme', name: 'ACME', state: 'sent' },
        { slug: 'docs', name: 'DOCS', state: 'stopped', error: 'No lead.' }
      ]
    })
    sendIntakeToProjects.mockResolvedValue({ state: 'sent' })
    await open({ deliveryPending: true })
    expect(screen.getByText('ACME: sent')).toBeTruthy()
    expect(screen.getByText('DOCS: not sent. No lead.')).toBeTruthy()
    expect(button('Check status')).toBeNull()
    expect(screen.queryByText(/has not taken it yet/)).toBeNull()
    // One project now would be refused: the parts hold the card.
    expect(button('→ ACME')).toBeNull()
    press('Send again')
    await flush()
    expect(sendIntakeToProjects.mock.calls[0][0]).toEqual(['docs'])
  })

  it('without projects, or on a main that cannot answer, keeps the chat hints', async () => {
    await open({ route: { ...base.route!, projects: undefined } } as Partial<HqIntake>)
    expect(button('Second chat')).toBeTruthy()
    expect(button('other…')).toBeNull()
    cleanup()
    Reflect.deleteProperty(pulseBell, 'projectLeadStates')
    await open()
    expect(button('Second chat')).toBeTruthy()
    expect(button('→ ACME')).toBeNull()
    cleanup()
    // The web client answers every method, with nothing.
    pulseBell.projectLeadStates = async () => undefined
    await open()
    expect(button('Second chat')).toBeTruthy()
    expect(button('→ ACME')).toBeNull()
  })

  it.each(['gmail', 'gitlab'])('a %s card has no project buttons', async (channel) => {
    await open({ channel })
    expect(button('→ ACME')).toBeNull()
  })

  it('two presses, then the chat: one message goes out', async () => {
    sendIntakeToProject.mockReturnValue(new Promise(() => {}))
    await open()
    press('→ ACME')
    press('→ ACME')
    press('→ STORE')
    press('Send to chat')
    await flush(5_000)
    expect(sendIntakeToProject).toHaveBeenCalledTimes(1)
    expect(sendToChat).not.toHaveBeenCalled()
  })

  it('several leads: main gets the picked one with its project, and no chat is written to past it', async () => {
    sendIntakeToProject.mockResolvedValue(severalLeads)
    await open()
    press('→ STORE')
    await flush()
    cleanup()
    await open()
    expect(screen.getByText('Several leads.')).toBeTruthy()
    expect(screen.getByText(/Open leads of «STORE»/)).toBeTruthy()
    press('acme/lead-b')
    await flush()
    expect(sendIntakeToProject.mock.calls.map(([slug, { lead }]) => [slug, lead])).toEqual([
      ['store', undefined],
      ['store', 'lead-b']
    ])
    expect(sendToChat).not.toHaveBeenCalled()
  })

  it('the leads of a card that says something new since are not offered', async () => {
    sendIntakeToProject.mockResolvedValue(severalLeads)
    await open()
    press('→ STORE')
    await flush()
    cleanup()
    await open({ text: 'Another request' })
    expect(button('→ STORE')).toBeTruthy()
    expect(button('acme/lead-b')).toBeNull()
  })

  it('a card that says something new since is sent, not checked', async () => {
    sendIntakeToProject.mockRejectedValueOnce(new Error('gone'))
    sendIntakeToProject.mockResolvedValue({ state: 'sent', ...taken })
    await open()
    press('→ ACME')
    await flush()
    cleanup()
    await open({ text: 'Another request' })
    press('→ ACME')
    await flush()
    expect(sendIntakeToProject.mock.calls.map(([, { check }]) => check)).toEqual([
      undefined,
      undefined
    ])
  })

  it('a refusal says why and leaves every way on open', async () => {
    sendIntakeToProject.mockResolvedValue({
      state: 'refused',
      reason: 'no-project',
      error: 'No page.'
    })
    await open()
    press('→ ACME')
    await flush()
    cleanup()
    await open()
    expect(screen.getByText('No page.')).toBeTruthy()
    expect(
      open === show ? button('Other chat…') : screen.getByLabelText('Note for the chat')
    ).toBeTruthy()
    press('→ STORE')
    await flush()
    expect(sendIntakeToProject.mock.calls.map(([slug]) => slug)).toEqual(['acme', 'store'])
  })

  it('a sent card is off with a word of where it went; main has closed it', async () => {
    sendIntakeToProject.mockResolvedValue({
      state: 'sent',
      ...taken,
      notice: 'The note did not go.'
    })
    await open()
    press('→ ACME')
    await flush()
    expect(isHqCardSettling(hqInboxCardId(id))).toBe(true)
    expect(toasts.success).toHaveBeenCalledWith('Sent to the lead of «ACME»')
    expect(toasts.warning).toHaveBeenCalledWith('The note did not go.', expect.anything())
    expect(closeIntake).not.toHaveBeenCalled()
  })

  it('a card a chat has or that is on its way has no project buttons', async () => {
    const chat = { chat: 'chat-1', title: 'One', at: AT }
    for (const extra of [
      { sent: chat },
      { taken: { ...chat, report: null } },
      { deliveryPending: true }
    ]) {
      await open(extra as unknown as Partial<HqIntake>)
      expect(button('→ ACME')).toBeNull()
      cleanup()
    }
  })

  it('a part that did not go brings the card back and says so', async () => {
    sendIntakeToProject.mockResolvedValue({
      state: 'partial',
      ...taken,
      note: 'A part did not go.'
    })
    await open()
    press('→ ACME')
    await flush()
    cleanup()
    await open()
    expect(screen.getByText('A part did not go.')).toBeTruthy()
    expect(closeIntake).not.toHaveBeenCalled()
  })
})

it('without projects the card keeps its main Send and a new chat in its project', async () => {
  await show({ ...withRepo, route: { ...withRepo.route!, projects: undefined } })
  expect(button('Send')?.getAttribute('data-main')).toBe('true')
  expect(button('New chat in Acme')).toBeTruthy()
})

it('a partial send names the project that has the message', async () => {
  sendIntakeToProject.mockResolvedValue({ state: 'partial', ...taken, note: 'A part did not go.' })
  await show()
  press('→ STORE')
  await flush()
  expect(screen.getByText('It had already gone to «acme». A part did not go.')).toBeTruthy()
})

it('the leads a check finds belong to the project pressed before it', async () => {
  sendIntakeToProject.mockRejectedValueOnce(new Error('gone')).mockResolvedValue(severalLeads)
  await show()
  press('→ ACME')
  await flush()
  press('→ STORE')
  await flush()
  press('acme/lead-b')
  await flush()
  expect(sendIntakeToProject.mock.calls.at(-1)).toMatchObject(['acme', { lead: 'lead-b' }])
})

it('leads another device’s press found are offered under their own project', async () => {
  sendIntakeToProject.mockResolvedValue({ ...severalLeads, project: 'acme' })
  await show()
  press('→ STORE')
  await flush()
  expect(screen.getByText(/Open leads of «acme»/i)).toBeTruthy()
  press('acme/lead-b')
  await flush()
  expect(sendIntakeToProject.mock.calls.at(-1)).toMatchObject(['acme', { lead: 'lead-b' }])
})

it('a picked lead that has left is no longer offered', async () => {
  sendIntakeToProject.mockResolvedValueOnce(severalLeads).mockResolvedValue({
    ...severalLeads,
    reason: 'not-lead',
    leads: [{ sessionId: 'lead-a', name: 'acme/lead-a' }]
  })
  await show()
  press('→ ACME')
  await flush()
  press('acme/lead-b')
  await flush()
  expect(button('acme/lead-a')).toBeTruthy()
  expect(button('acme/lead-b')).toBeNull()
  expect(sendToChat).not.toHaveBeenCalled()
})

it('a card no project can take keeps its chat hints', async () => {
  projectLeadStates.mockImplementation(async (slugs) =>
    slugs.map((slug) => ({ slug, state: 'blocked', reason: 'unsupported', error: 'No.' }))
  )
  await show()
  expect(button('→ ACME')).toBeNull()
  expect(button('Second chat')).toBeTruthy()
})

it.each<[string, HqCardParts, string | null]>([
  ['names who main says has it', { state: 'sent', names: ['ACME'] }, 'Sent to: ACME'],
  ['names nobody main does not', { state: 'sent' }, 'The project leads have it'],
  ['edited since comes back and says so', { state: 'sent', names: ['ACME'], edited: true }, null]
])('a send to several %s', async (_name, answer, said) => {
  sendIntakeToProjects.mockResolvedValue(answer)
  await show()
  press('several…')
  press('→ ACME')
  press('→ DOCS')
  press('Send to 2 projects')
  await flush()
  expect(toasts.success.mock.calls).toEqual(said ? [[said]] : [])
  expect(!!screen.queryByText(/Sent to: ACME, as it was before the edit/)).toBe(!said)
})

it.each<[string, HqCardParts | null, boolean]>([
  ['sent to all while nobody asked is off', { state: 'sent' }, true],
  ['changed or closed elsewhere stops waiting and says so', null, false]
])('a card %s', async (_name, answer, off) => {
  sendIntakeToProjects.mockResolvedValue({
    state: 'parts',
    parts: [{ slug: 'acme', name: 'ACME', state: 'waiting' }]
  })
  intakeCardParts.mockResolvedValue(answer)
  await show()
  press('several…')
  press('→ ACME')
  press('→ DOCS')
  press('Send to 2 projects')
  await flush(3_000)
  expect(toasts.dismiss).toHaveBeenCalledWith('loading')
  expect(isHqCardSettling(hqInboxCardId(id))).toBe(off)
  expect(!!screen.queryByText(hqSendToProjectStop('gone').error)).toBe(!off)
})

it('a send that waits on a busy lead says where it stands, and the card stays away', async () => {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      wt: [{ contentType: 'agent-session', entityId: 'lead-1', label: 'Lead' }]
    } as never
  })
  sendIntakeToProject.mockResolvedValue({ ...waiting, waitingFor: 'lead-1' })
  await show()
  press('→ ACME')
  await flush(5 * 60_000)
  expect(toasts.info.mock.calls).toEqual([
    [waiting.note, { id: 'loading', duration: expect.any(Number) }]
  ])
  expect(isHqCardSettling(hqInboxCardId(id))).toBe(true)
})

it('a send to several says who has it and who waits', async () => {
  const answer: HqCardParts = {
    state: 'parts',
    parts: [
      { slug: 'acme', name: 'ACME', state: 'sent' },
      { slug: 'docs', name: 'DOCS', state: 'waiting' }
    ]
  }
  sendIntakeToProjects.mockResolvedValue(answer)
  intakeCardParts.mockResolvedValue(answer)
  await show()
  press('several…')
  press('→ ACME')
  press('→ DOCS')
  press('Send to 2 projects')
  await flush(20_000)
  expect(toasts.info.mock.calls.map(([text]) => text)).toEqual([
    'Sent to: ACME. On its way to: DOCS.'
  ])
})

it('a send to several with one stopped gives the card back in a minute and its buttons in ten', async () => {
  const answer: HqCardParts = {
    state: 'parts',
    parts: [
      { slug: 'acme', name: 'ACME', state: 'stopped', error: 'Pick a lead.' },
      { slug: 'docs', name: 'DOCS', state: 'waiting' }
    ]
  }
  sendIntakeToProjects.mockResolvedValue(answer)
  intakeCardParts.mockResolvedValue(answer)
  await show()
  press('several…')
  press('→ ACME')
  press('→ DOCS')
  press('Send to 2 projects')
  const card = hqInboxCardId(id)
  await flush(59_000)
  expect(isHqCardSettling(card)).toBe(true)
  await flush(2_000)
  expect(isHqCardSettling(card)).toBe(false)
  expect(refuseSecondHqAnswer(card)).toBe(true)
  await flush(10 * 60_000)
  expect(refuseSecondHqAnswer(card)).toBe(false)
})

describe('the popup', () => {
  it('once out in parts, takes no new note: a repeat brings the first words', async () => {
    intakeCardParts.mockResolvedValue({
      state: 'parts',
      parts: [{ slug: 'docs', name: 'DOCS', state: 'stopped', error: 'No lead.' }]
    })
    await showPopup({ ...withRepo, deliveryPending: true })
    expect(button('Send again')).toBeTruthy()
    expect(screen.getByLabelText('Note for the chat')).toHaveProperty('disabled', true)
    expect(screen.getByText('A repeat brings the words of the first press.')).toBeTruthy()
    expect(button('Send to chat')).toHaveProperty('disabled', true)
  })

  it('an ordinary card on its way keeps its note open', async () => {
    await showPopup({ ...withRepo, deliveryPending: true })
    expect(screen.getByLabelText('Note for the chat')).toHaveProperty('disabled', false)
    expect(button('Send to chat')).toHaveProperty('disabled', false)
  })

  it('a project, then Skip: the card on its way is not closed', async () => {
    sendIntakeToProject.mockReturnValue(new Promise(() => {}))
    await showPopup()
    press('→ ACME')
    press('Skip')
    await flush()
    expect(closeIntake).not.toHaveBeenCalled()
  })

  it('a refused one pops again with its note', async () => {
    pulseBell.list = async () => [itemOf(base)]
    sendIntakeToProject.mockResolvedValue({
      state: 'partial',
      ...taken,
      note: 'A part did not go.'
    })
    await showPopup()
    writeNote('Today')
    press('→ ACME')
    await flush()
    cleanup()
    expect(toasts.custom).toHaveBeenCalledTimes(2)
    await drawPopup()
    expect(screen.getByText('A part did not go.')).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('Note for the chat').value).toBe('Today')
  })

  it('a note that did not go stays readable and can be copied once the card has left', async () => {
    sendIntakeToProject.mockResolvedValue({ state: 'sent', ...taken, notice: HQ_WORDS_NOT_SENT })
    await showPopup()
    writeNote('Today')
    press('→ ACME')
    await flush()
    expect(sendIntakeToProject).toHaveBeenCalledTimes(1)
    expect(toasts.warning).toHaveBeenCalledOnce()
    const [said, options] = toasts.warning.mock.calls[0]!
    expect(said).toBe(HQ_WORDS_NOT_SENT)
    expect(options).toMatchObject({ description: 'Today', duration: Number.POSITIVE_INFINITY })
    options.action.onClick(new MouseEvent('click'))
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('Today')
  })

  it.each([
    ['Tomorrow', 1],
    ['Today', 0]
  ])(
    'after a lost answer to «Today», the note «%s» is reported unsent %i times',
    async (note, times) => {
      sendIntakeToProject.mockRejectedValueOnce(new Error('gone'))
      sendIntakeToProject.mockResolvedValueOnce(waiting)
      sendIntakeToProject.mockResolvedValue({ state: 'sent', ...taken })
      await showPopup()
      writeNote('Today')
      press('→ ACME')
      await flush()
      cleanup()
      await showPopup()
      writeNote(note)
      press('→ ACME')
      await flush(5_000)
      expect(sendIntakeToProject.mock.calls.map(([, { check }]) => check)).toEqual([
        undefined,
        true,
        true
      ])
      expect(toasts.warning.mock.calls.map(([said]) => said)).toEqual(
        Array.from({ length: times }, () => HQ_WORDS_NOT_SENT)
      )
    }
  )
})

describe('the hint', () => {
  it.each<[HqProjectLeadState, RegExp]>([
    [{ slug: 'acme', state: 'open', sessionId: 'lead-1' }, /lead is open/],
    [{ slug: 'acme', state: 'new' }, /a new chat starts/],
    [{ slug: 'acme', state: 'opening' }, /lead is opening/],
    [
      { slug: 'acme', state: 'blocked', reason: 'other-room', error: 'Another room.' },
      /Cannot send now: Another room\./
    ]
  ])('says what the main button does: %o', async (state, words) => {
    projectLeadStates.mockResolvedValue([state])
    await show()
    expect(screen.getByText(words)).toBeTruthy()
  })

  it('several leads are offered before any press', async () => {
    projectLeadStates.mockResolvedValue([
      {
        slug: 'acme',
        state: 'blocked',
        reason: 'several-leads',
        error: 'Several leads.',
        leads: [{ sessionId: 'lead-a', name: 'acme/lead-a' }]
      }
    ])
    await show()
    sendIntakeToProject.mockResolvedValue({ state: 'sent', ...taken })
    press('acme/lead-a')
    await flush()
    expect(sendIntakeToProject.mock.calls).toMatchObject([['acme', { lead: 'lead-a' }]])
  })
})

describe('the send', () => {
  it('repeats of a waiting send only check, and the lock holds until the answer', async () => {
    sendIntakeToProject
      .mockResolvedValueOnce({ ...waiting, notice: 'The note did not go.' })
      .mockResolvedValueOnce(waiting)
      .mockResolvedValue({ state: 'sent', ...taken })
    await show()
    press('→ ACME')
    await flush(1_000)
    press('→ STORE')
    press('Send to chat')
    await flush(5_000)
    expect(sendIntakeToProject.mock.calls.map(([slug, { check }]) => [slug, check])).toEqual([
      ['acme', undefined],
      ['acme', true],
      ['acme', true]
    ])
    expect(sendToChat).not.toHaveBeenCalled()
    expect(toasts.warning).toHaveBeenCalledWith('The note did not go.', expect.anything())
    expect(closeIntake).not.toHaveBeenCalled()
  })

  it('after a lost answer the next press asks before it sends', async () => {
    sendIntakeToProject.mockRejectedValueOnce(new Error('gone')).mockResolvedValueOnce({
      state: 'refused',
      reason: 'no-record',
      error: 'Nothing shows it was sent.'
    })
    sendIntakeToProject.mockResolvedValue({ state: 'sent', ...taken })
    await show()
    for (let press_ = 0; press_ < 3; press_ += 1) {
      press('→ ACME')
      await flush()
    }
    expect(sendIntakeToProject.mock.calls.map(([, { check }]) => check)).toEqual([
      undefined,
      true,
      undefined
    ])
  })

  it('the popup’s note goes along', async () => {
    sendIntakeToProject.mockResolvedValue({ state: 'sent', ...taken })
    await showPopup()
    fireEvent.change(screen.getByLabelText('Note for the chat'), { target: { value: 'Today' } })
    press('→ ACME')
    await flush()
    expect(sendIntakeToProject.mock.calls[0]![1]).toMatchObject({ id, note: 'Today' })
  })

  it('«other…» lists every project but HQ', async () => {
    useAppStore.setState({
      settings: { hqPath: '/hq' },
      repos: [{ id: 'hq', path: '/hq', displayName: 'HQ' }]
    } as never)
    sendIntakeToProject.mockResolvedValue({ state: 'sent', ...taken, project: 'zoo' })
    await show()
    fireEvent.keyDown(screen.getByRole('button', { name: 'other…' }), { key: 'Enter' })
    await flush()
    expect(screen.getAllByRole('menuitem').map((row) => row.textContent)).toEqual(['bakery', 'zoo'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'zoo' }))
    await flush()
    expect(sendIntakeToProject.mock.calls.map(([slug]) => slug)).toEqual(['zoo'])
  })
})

it('a card on its way offers its check; one under review has no project buttons', async () => {
  await show({ deliveryPending: true })
  expect(button('Check status')).toBeTruthy()
  cleanup()
  await show({}, { actions: [{ id: HQ_INCOMING_REVIEW_ACTION, label: 'Review' }] } as never)
  expect(button('→ ACME')).toBeNull()
})
