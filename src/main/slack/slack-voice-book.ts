import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { hqIntakeKey } from '../../shared/hq-slack-intake'
import { asSlackRecord } from './slack-request'
import { VoiceProblem } from './slack-voice-audio'

const DAY_MS = 24 * 60 * 60_000
/** As long as the router looks back: an older message gets no card any more. */
const WAIT_MAX_MS = 7 * DAY_MS
const KEEP_MS = 30 * DAY_MS
const RETRY_MS = [60_000, 10 * 60_000]
const LATER_FIRST_MS = 5 * 60_000
const LATER_MAX_MS = 60 * 60_000
/** How long a message the owner marked himself waits for its words before its card goes up without them. */
const SOON_MS = 5 * 60_000
/** Slack transcribes a clip within a minute or two when it does; after that this Mac does. */
const SLACK_BUSY_MS = 3 * 60_000
/** Why two: a poll can fail after it read. Why no more: the search cannot see a later answer to it. */
const LATE_READS = 2

type VoiceRecord = {
  /** The message, for the log. */
  key: string
  /** When the message was sent, and when its words were first asked for (ms). */
  at: number
  asked: number
  tries: number
  waits: number
  next: number
  text?: string
  /** No words will come from here: the reason, or `slack` once Slack's own were used. */
  end?: string
}

type LateMessage = { match: Record<string, unknown>; files: string[]; reads: number }

type VoiceState = { files: Record<string, VoiceRecord>; late: Record<string, LateMessage> }

export type SlackVoiceBook = {
  textOf: (fileId: string) => string | undefined
  /** Queues what neither Slack nor this Mac has heard yet. `slackHeard`: Slack gave its words itself;
   *  `slackBusy`: it is still at it. */
  ask: (
    message: { channel: string; ts: string; match?: Record<string, unknown> },
    files: readonly { id: string; slackHeard: boolean; slackBusy?: boolean }[]
  ) => 'soon' | 'waiting' | 'done'
  /** Messages whose words came; the search may no longer reach them. Each is given to two reads. */
  late: () => Record<string, unknown>[]
  lateRead: (matches: readonly Record<string, unknown>[]) => void
  /** Transcribes everything due, one file at a time; resolves when nothing is due. */
  run: () => Promise<void>
}

export type SlackVoiceBookDeps = {
  path: string
  enabled: () => boolean
  /** Gives the words to `heard` in the same step it checks they may be kept; rejects when there are none. */
  transcribe: (fileId: string, heard: (words: string) => void) => Promise<void>
  note: (key: string, outcome: string) => void
  now: () => number
  /** Calls back once after `ms`; replaces the earlier wake. */
  wake: (ms: number, run: () => void) => void
}

function parse(raw: string): VoiceState {
  const saved = asSlackRecord(JSON.parse(raw))
  const files: VoiceState['files'] = {}
  for (const [id, value] of Object.entries(asSlackRecord(saved.files))) {
    const { key, at, asked, tries, text, end } = asSlackRecord(value)
    if (typeof key === 'string' && typeof at === 'number' && typeof asked === 'number') {
      files[id] = {
        key,
        at,
        asked,
        tries: typeof tries === 'number' ? tries : 0,
        // Why from zero: a restart is when a missing right, model or network is most likely back.
        waits: 0,
        next: 0,
        ...(typeof text === 'string' ? { text } : {}),
        ...(typeof end === 'string' ? { end } : {})
      }
    }
  }
  const late: VoiceState['late'] = {}
  for (const [key, value] of Object.entries(asSlackRecord(saved.late))) {
    const row = asSlackRecord(value)
    if (Array.isArray(row.files) && typeof row.reads === 'number') {
      late[key] = {
        match: asSlackRecord(row.match),
        files: row.files.filter((id) => typeof id === 'string'),
        reads: row.reads
      }
    }
  }
  return { files, late }
}

/** What is kept of a voice message to read it again later: ids and its place, nothing said in it. */
function kept(match: Record<string, unknown>): Record<string, unknown> {
  const files = Array.isArray(match.files) ? match.files.map(asSlackRecord) : []
  return {
    channel: { id: asSlackRecord(match.channel).id },
    ts: match.ts,
    user: match.user,
    text: match.text,
    thread_ts: match.thread_ts,
    permalink: match.permalink,
    files: files.map(({ id, name, mimetype, subtype }) => ({ id, name, mimetype, subtype }))
  }
}

export function createSlackVoiceBook(deps: SlackVoiceBookDeps): SlackVoiceBook {
  let state: VoiceState
  try {
    state = parse(readFileSync(deps.path, 'utf8'))
  } catch {
    state = { files: {}, late: {} }
  }
  let running: Promise<void> | null = null

  const open = (id: string): boolean => {
    const record = state.files[id]
    return !!record && record.text === undefined && record.end === undefined
  }

  const save = (): void => {
    const now = deps.now()
    state.files = Object.fromEntries(
      Object.entries(state.files).filter(([, { asked }]) => asked > now - KEEP_MS)
    )
    for (const [key, message] of Object.entries(state.late)) {
      const settled = !message.files.some(open)
      if (settled && !message.files.some((id) => state.files[id]?.text !== undefined)) {
        delete state.late[key]
      }
    }
    try {
      mkdirSync(dirname(deps.path), { recursive: true })
      // Why 0600: it holds people's words. Why the rename: a crash mid-write must not lose them.
      writeFileSync(`${deps.path}.tmp`, JSON.stringify(state), { mode: 0o600 })
      renameSync(`${deps.path}.tmp`, deps.path)
    } catch (error) {
      console.warn('[slack-voice] the transcripts were not saved:', error)
    }
  }

  const settle = (record: VoiceRecord, problem: VoiceProblem): void => {
    const now = deps.now()
    const reason = problem.message
    if (problem.kind === 'later') {
      if (now - record.at > WAIT_MAX_MS) {
        record.end = reason
        deps.note(record.key, `Mac transcription given up after a week: ${reason}`)
        return
      }
      record.next = now + Math.min(LATER_FIRST_MS * 2 ** record.waits, LATER_MAX_MS)
      record.waits += 1
      deps.note(record.key, `Mac transcription waits: ${reason}`)
      return
    }
    const pause = RETRY_MS[record.tries]
    record.tries += 1
    if (problem.kind === 'never' || pause === undefined) {
      record.end = reason
      deps.note(record.key, `Mac transcription failed: ${reason}`)
      return
    }
    record.next = now + pause
    deps.note(record.key, `Mac transcription will be tried again: ${reason}`)
  }

  const nextDue = (): [string, VoiceRecord] | undefined =>
    Object.entries(state.files)
      .filter(([id]) => open(id))
      .sort(([, a], [, b]) => a.next - b.next || a.at - b.at)[0]

  const drain = async (): Promise<void> => {
    for (;;) {
      const due = nextDue()
      if (!due) {
        return
      }
      if (!deps.enabled()) {
        deps.wake(LATER_FIRST_MS, () => void run())
        return
      }
      const [id, record] = due
      const wait = record.next - deps.now()
      if (wait > 0) {
        deps.wake(wait, () => void run())
        return
      }
      const finish = (outcome: VoiceProblem | string): void => {
        // Slack's own words can arrive meanwhile; the card already reads by them.
        if (state.files[id] !== record || !open(id)) {
          return
        }
        if (outcome instanceof VoiceProblem) {
          settle(record, outcome)
        } else if (outcome.trim()) {
          record.text = outcome.trim()
          deps.note(record.key, 'Mac transcription ready')
        } else {
          settle(record, new VoiceProblem('never', 'no speech in it'))
        }
        save()
      }
      await deps
        .transcribe(id, finish)
        .catch((error: unknown) =>
          finish(
            error instanceof VoiceProblem
              ? error
              : new VoiceProblem('retry', 'the speech engine failed')
          )
        )
    }
  }

  const run = (): Promise<void> => {
    running ??= drain().finally(() => {
      running = null
    })
    return running
  }

  const book: SlackVoiceBook = {
    textOf: (id) => state.files[id]?.text,
    ask: ({ channel, ts, match }, files) => {
      const now = deps.now()
      const at = Math.round(Number(ts) * 1000)
      let changed = false
      for (const { id, slackHeard, slackBusy } of files) {
        const record = state.files[id]
        if (slackHeard) {
          // Why it stays so: words that change under a card would make it a new request.
          if (record && open(id)) {
            record.end = 'slack'
            changed = true
          }
        } else if (!record && deps.enabled() && now - at < WAIT_MAX_MS) {
          const key = hqIntakeKey({ channel, ts })
          const next = slackBusy ? at + SLACK_BUSY_MS : 0
          state.files[id] = { key, at, asked: now, tries: 0, waits: 0, next }
          changed = true
        }
      }
      const pending = deps.enabled() ? files.filter(({ id }) => open(id)) : []
      const key = `${channel}|${ts}`
      if (pending.length && match && !state.late[key]) {
        state.late[key] = { match: kept(match), files: files.map(({ id }) => id), reads: 0 }
        changed = true
      }
      if (changed) {
        save()
      }
      if (!pending.length) {
        return 'done'
      }
      deps.wake(0, () => void run())
      return pending.every(({ id }) => {
        const { waits, tries, asked } = state.files[id]
        return !waits && !tries && now - asked < SOON_MS
      })
        ? 'soon'
        : 'waiting'
    },
    late: () =>
      Object.values(state.late)
        .filter(({ files }) => !files.some(open))
        .map(({ match }) => match),
    lateRead: (matches) => {
      for (const [key, message] of Object.entries(state.late)) {
        if (matches.includes(message.match)) {
          message.reads += 1
          if (message.reads >= LATE_READS) {
            delete state.late[key]
          }
        }
      }
      if (matches.length) {
        save()
      }
    },
    run
  }
  if (nextDue()) {
    deps.wake(0, () => void run())
  }
  return book
}

let source: () => SlackVoiceBook | null = () => null

/** One place gives every reader of a voice message the same words: the card, and the check before a send. */
export function setSlackVoiceBook(next: (() => SlackVoiceBook | null) | null): void {
  source = next ?? (() => null)
}

export function slackVoiceBook(): SlackVoiceBook | null {
  return source()
}
