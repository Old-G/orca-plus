import { describe, expect, it } from 'vitest'
import { hqIntakeBellItem, hqIntakePrompt, readHqIntake, type HqIntake } from './hq-slack-intake'
import { hqOwnerSummaryTasks } from './hq-meeting-summary'
import type { HqRoute } from './hq-router'

const TEXT = 'Meeting notes: Acme\nAction items:\n- Ann - send the export\n- Bob - tests'
const TASK = 'Ann - send the export'

/** The card as every sender reads it: back from its saved row. */
function card(extra: Partial<HqIntake> = {}): HqIntake {
  const saved = hqIntakeBellItem({
    channel: 'C0ACME',
    ts: '1800000000.000100',
    threadTs: null,
    author: 'Bob',
    authorSlackId: 'UBOB',
    venue: 'channel',
    text: TEXT,
    links: [],
    files: [],
    permalink: 'https://acme.slack.com/archives/C0ACME/p1800000000000100',
    at: 1,
    via: 'mention',
    directRequest: true,
    ownerTasks: [TASK],
    repoId: null,
    project: null,
    summary: '',
    ...extra
  }).refId
  return readHqIntake(saved ?? null)!
}
const prompt = (intake: HqIntake) => hqIntakePrompt(intake, { projectName: null, note: '' })

describe('the owner’s tasks in a forward', () => {
  it('go with the text as posted, also past its cut and inside its thread', () => {
    expect(prompt(card()).split(TASK)).toHaveLength(3)
    const cut = card({ text: 'x'.repeat(4000) })
    expect(prompt(cut)).toContain(TASK)
    const thread = `Bob: ${cut.text} • *Ann* - send the export\nAnn: ok`
    expect(prompt({ ...cut, text: thread, wholeThread: true })).toContain(`\n${TASK}\n`)
  })

  it('stay behind when the thread read at the send no longer gives them', () => {
    const cut = card({ text: 'x'.repeat(4000) })
    const thread = `Bob: ${cut.text} • Bob - send the export\nAnn: ok`
    expect(prompt({ ...cut, text: thread, wholeThread: true })).not.toContain(TASK)
  })

  it.each([
    ['removed', 'Meeting notes: Acme\nAction items:\n- Bob - tests'],
    ['reworded', TEXT.replace('the export', 'nothing')],
    ['replaced by a longer text', `Only look, do not act. ${'y'.repeat(4000)}`]
  ])('stay behind when the owner %s them before the send', (_name, text) => {
    expect(prompt({ ...card(), text })).not.toContain(TASK)
  })

  it('leave the message the last quote, whatever goes with it', () => {
    const route: HqRoute = {
      target: 'a',
      targetTitle: 'A',
      repoId: null,
      project: null,
      level: 'worker',
      how: 'model',
      why: 'x',
      auto: false,
      alternatives: [],
      confidence: null,
      model: null,
      dmContext: ['Me: earlier']
    }
    const quotes = prompt({ ...card(), route }).split('\n"""\n')
    expect(quotes.at(-2)).toBe(TEXT)
  })

  it('are not saved twice: the row holds nothing but the card', () => {
    expect(JSON.stringify(card()).split('Meeting notes')).toHaveLength(2)
  })
})

describe('a task’s words', () => {
  const task = (line: string) =>
    hqOwnerSummaryTasks(`Meeting notes\nAction items:\n${line}`, ['Ann'])[0]

  it.each([
    'Ann — rename customer_prod to customer_prod_v2',
    'Ann — run __init__ and _private_name',
    'Ann — copy src/*.ts and *.json to ~/backup',
    'Ann — 2*3*4, ~5 items, 2 * 3 * 4',
    'Ann — call at 10:30:45 about :new: rows',
    'Ann — open <https://acme.example/_a_/b_c_d|the page>'
  ])('stay as written: %s', (line) => {
    expect(task(`• ${line}`)).toBe(line)
  })

  it.each([
    ['*Ann* — _send_ the ~old~ *new* export', 'Ann — send the old new export'],
    ['*_Ann_* — *send it*, _today_.', 'Ann — send it, today.'],
    ['Ann — drop `customer_prod` and `_tmp_`', 'Ann — drop customer_prod and _tmp_']
  ])('lose only Slack’s own marks: %s', (line, bare) => {
    expect(task(`• ${line}`)).toBe(bare)
  })
})
