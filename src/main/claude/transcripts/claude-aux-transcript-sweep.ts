// Custom build (aux-transcripts): Orca+'s own short `claude -p` runs (chat names, effort pick, HQ
// checks) each left a transcript in ~/.claude/projects — ~11k files, ~1.9 GB, read by nobody: the
// answer is the run's stdout. New runs pass --no-session-persistence; this removes the ones already
// written, and any an older CLI still writes. People's chats are never matched: a file goes only
// when it holds exactly one prompt, sent by `claude -p` (entrypoint sdk-cli — a person's terminal
// chat is `cli`, an Orca+ native chat `orca`), and that prompt opens with one of Orca+'s own fixed
// prompt openings below.
import { open, readdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CLAUDE_HEADLESS_ENTRYPOINT } from '../../../shared/agent-launch/startup/claude-chat-entrypoint'
import { CONVERSATION_NAME_PROMPT_OPENING } from '../../../shared/text-generation/text-task-prompt-openings'

/** The first words of every prompt Orca+ sends to a throwaway `claude -p`, as they reach disk. */
export const AUX_PROMPT_OPENINGS: readonly string[] = [
  CONVERSATION_NAME_PROMPT_OPENING,
  // auto-effort/haiku-effort-pick.ts
  'How much reasoning effort does the coding agent need',
  // hq-today/hq-in-work.ts
  'The user opened an agent chat. Which of these conversations',
  // hq-today/hq-feed-posts.ts
  'Ты пишешь ленту «что сделано»',
  // hq-today/hq-slack-waiting-replies.ts
  'A chat asked a person several questions in Slack',
  'A chat asked a person a question in Slack',
  // hq-today/hq-ledger-drafts.ts (proved by AUX_PROMPT_CONTINUATIONS)
  'A conversation in ',
  // shared/hq-reply-owner-talk.ts
  'An AI chat working on a task asked a person',
  // hq-today/hq-slack-intake-suggest.ts, shared/hq-router-model.ts
  'You route a Slack message the user wants',
  "You route a message to one of an engineering manager's open AI chats",
  // shared/hq-reply-routing.ts
  'A chat asked a person something; the person answered',
  // hq-today/hq-ledger-promises.ts
  "The user's own messages to colleagues, today is",
  // hq-today/hq-ledger-guess.ts, hq-today/hq-intake-decide.ts (proved by AUX_PROMPT_CONTINUATIONS)
  'A new conversation started in ',
  // shared/hq-mr-watch.ts
  'Which GitLab repository holds the code of this project',
  // shared/hq-clickup-triage.ts
  'Ты разбираешь изменения в задачах ClickUp',
  // shared/hq-triage.ts (hqTaskQuestionsPrompt)
  'Ты помогаешь владельцу разобрать задачу из ClickUp',
  // shared/hq-router-topics.ts
  'A colleague wrote the engineering manager in Slack',
  // earlier versions of the reply and intake prompts, still on disk
  'In a work chat (Slack or ClickUp), one person asked',
  'A person wrote these Slack messages to an AI chat',
  // shared/hq-slack-request-prompts.ts (hqClickUpReplyPrompt)
  'Ты пишешь ответ владельца на последний комментарий в его задаче ClickUp.',
  // shared/hq-voice-prompts.ts (hqVoicePrompt, one per mode)
  'Перепиши надиктованное в задание для ИИ-агента (Claude Code) по-русски.',
  'Перепиши надиктованное в сообщение коллеге в Slack от лица владельца',
  'Преврати надиктованное в описание новой задачи ClickUp (Markdown).',
  'Оформи надиктованное как короткую заметку-идею (Markdown).'
]

// Openings that name a place (`A conversation in ${where}`) are short enough for a stranger's
// `claude -p` to share; there the fixed words after the place, in the first line, must follow too.
const AUX_PROMPT_CONTINUATIONS: Readonly<Record<string, readonly string[]>> = {
  'A conversation in ': [
    ' may wait on the user. Read the whole talk',
    ' waits on the user. Write his card',
    // earlier draft prompt (ae14b7cd957..66388bed272), still on disk
    ' waits on the user. Say what kind of message'
  ],
  'A new conversation started in ': ['; its first message is from ', '; the message below is from ']
}

/** True when a whole first prompt is one Orca+ sends: its opening, and its fixed continuation if any. */
export function isAuxPrompt(prompt: string): boolean {
  const firstLine = prompt.split('\n', 1)[0]
  return AUX_PROMPT_OPENINGS.some((opening) => {
    if (!prompt.startsWith(opening)) {
      return false
    }
    const continuations = AUX_PROMPT_CONTINUATIONS[opening]
    return !continuations || continuations.some((words) => firstLine.includes(words))
  })
}

// The first prompt sits in the first few hundred bytes (after the session-owner and route lines).
const HEAD_BYTES = 8192
// A run still writing is never touched.
export const AUX_SWEEP_MIN_AGE_MS = 60 * 60 * 1000
const FIRST_PROMPT = /"content":(?:"|\[\{"type":"text","text":")/

// The file's text is JSON: quotes, backslashes and newlines in an opening are escaped there.
const ESCAPED_OPENINGS = AUX_PROMPT_OPENINGS.map((opening) => JSON.stringify(opening).slice(1, -1))

/** Cheap first look: the transcript's first prompt opens like one of Orca+'s own runs. */
export function isAuxTranscriptHead(head: string): boolean {
  const match = FIRST_PROMPT.exec(head)
  if (!match) {
    return false
  }
  const prompt = head.slice(match.index + match[0].length)
  return ESCAPED_OPENINGS.some((opening) => prompt.startsWith(opening))
}

function promptText(content: unknown): string | null {
  if (typeof content === 'string') {
    return content
  }
  if (!Array.isArray(content)) {
    return null
  }
  const texts = content
    .filter(
      (part): part is { type: 'text'; text: string } =>
        !!part && part.type === 'text' && typeof part.text === 'string'
    )
    .map((part) => part.text)
  return texts.length > 0 ? texts.join('\n') : null
}

/** Proof from the whole file: one prompt only, sent by `claude -p`, opening like an Orca+ run. */
export function isAuxTranscript(text: string): boolean {
  const prompts: string[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) {
      continue
    }
    let record: { type?: unknown; entrypoint?: unknown; message?: { content?: unknown } }
    try {
      record = JSON.parse(line)
    } catch {
      // A line that is not JSON proves nothing: keep the file.
      return false
    }
    if (record.type !== 'user') {
      continue
    }
    if (record.entrypoint !== CLAUDE_HEADLESS_ENTRYPOINT) {
      return false
    }
    const prompt = promptText(record.message?.content)
    if (prompt !== null) {
      prompts.push(prompt)
    }
  }
  return prompts.length === 1 && isAuxPrompt(prompts[0])
}

async function readHead(path: string): Promise<string> {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(HEAD_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

// A file resumed or replaced while it was read is left for the next pass to judge again.
function sameFile(
  before: { ino: number; size: number; mtimeMs: number },
  after: { ino: number; size: number; mtimeMs: number }
): boolean {
  return before.ino === after.ino && before.size === after.size && before.mtimeMs === after.mtimeMs
}

function isGone(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

type DirEntry = { name: string; dir: boolean; file: boolean }

async function listDir(path: string): Promise<DirEntry[] | null> {
  try {
    const entries = await readdir(path, { withFileTypes: true })
    return entries.map((e) => ({ name: e.name, dir: e.isDirectory(), file: e.isFile() }))
  } catch (error) {
    return isGone(error) ? [] : null
  }
}

export type AuxSweepResult = {
  checked: number
  removed: number
  bytes: number
  /** Real root folder → files changed up to this time are judged; absent when the pass missed some. */
  checkedThrough: Record<string, number>
}

/** Removes `<root>/<project>/<session>.jsonl` files of Orca+'s own runs, changed in [since, now - minAge]. */
export async function sweepClaudeAuxTranscripts(input: {
  roots: readonly string[]
  /** Per real root folder: files changed before this were judged by an earlier pass. */
  since: Readonly<Record<string, number>>
  now: number
  minAgeMs?: number
  /** Yields between files so a first pass over tens of thousands never blocks the main process. */
  pause?: () => Promise<void>
}): Promise<AuxSweepResult> {
  const until = input.now - (input.minAgeMs ?? AUX_SWEEP_MIN_AGE_MS)
  const result: AuxSweepResult = { checked: 0, removed: 0, bytes: 0, checkedThrough: {} }
  // Account homes share one `projects` folder through symlinks; each real folder is walked once.
  const roots = new Set<string>()
  for (const root of input.roots) {
    const real = await realpath(root).catch(() => null)
    if (real) {
      roots.add(real)
    }
  }
  for (const root of roots) {
    const since = input.since[root] ?? 0
    // Any folder or file this pass could not judge keeps the root's mark where it was.
    let complete = true
    const projects = await listDir(root)
    if (!projects) {
      continue
    }
    for (const project of projects) {
      if (!project.dir) {
        continue
      }
      const folder = join(root, project.name)
      const entries = await listDir(folder)
      if (!entries) {
        complete = false
        continue
      }
      for (const entry of entries) {
        if (!entry.file || !entry.name.endsWith('.jsonl')) {
          continue
        }
        const path = join(folder, entry.name)
        try {
          const info = await stat(path)
          if (info.mtimeMs < since || info.mtimeMs > until) {
            continue
          }
          result.checked += 1
          if (
            isAuxTranscriptHead(await readHead(path)) &&
            isAuxTranscript(await readFile(path, 'utf8')) &&
            sameFile(info, await stat(path))
          ) {
            await unlink(path)
            result.removed += 1
            result.bytes += info.size
          }
        } catch (error) {
          if (!isGone(error)) {
            complete = false
          }
        }
        if (input.pause && result.checked % 200 === 0) {
          await input.pause()
        }
      }
    }
    if (complete) {
      result.checkedThrough[root] = until
    }
  }
  return result
}

const FIRST_DELAY_MS = 5 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_DELAY_MS = 7 * DAY_MS

/** Next wait: a day after a pass that removed files, otherwise twice the last wait, up to a week. */
export function nextAuxSweepDelay(lastDelayMs: number, removed: number): number {
  return removed > 0 ? DAY_MS : Math.min(Math.max(lastDelayMs, DAY_MS / 2) * 2, MAX_DELAY_MS)
}

type SweepState = { checkedThrough: Record<string, number> }

async function readState(path: string): Promise<SweepState> {
  try {
    const saved: unknown = JSON.parse(await readFile(path, 'utf8'))
    const stored =
      saved && typeof saved === 'object' && 'checkedThrough' in saved ? saved.checkedThrough : null
    const marks: Record<string, number> = {}
    if (stored && typeof stored === 'object') {
      for (const [root, at] of Object.entries(stored)) {
        if (typeof at === 'number' && Number.isFinite(at)) {
          marks[root] = at
        }
      }
    }
    return { checkedThrough: marks }
  } catch {
    return { checkedThrough: {} }
  }
}

/** Sweeps 5 minutes after start, then backs off: a day after removals, doubling to a week when idle. */
export function startClaudeAuxTranscriptSweep(deps: {
  roots: () => readonly string[]
  statePath: () => string
  now?: () => number
}): () => void {
  const now = deps.now ?? Date.now
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let delay = DAY_MS / 2

  const schedule = (ms: number): void => {
    if (stopped) {
      return
    }
    timer = setTimeout(() => void pass(), ms)
    timer.unref?.()
  }

  const pass = async (): Promise<void> => {
    let removed = 0
    try {
      const statePath = deps.statePath()
      const state = await readState(statePath)
      const result = await sweepClaudeAuxTranscripts({
        roots: deps.roots(),
        since: state.checkedThrough,
        now: now(),
        pause: () => new Promise((resolve) => setImmediate(resolve))
      })
      removed = result.removed
      await writeFile(
        statePath,
        JSON.stringify({
          checkedThrough: { ...state.checkedThrough, ...result.checkedThrough },
          checked: result.checked,
          removed: result.removed,
          bytes: result.bytes
        })
      )
      if (result.removed > 0) {
        console.info(
          `[aux-transcripts] removed ${result.removed} of ${result.checked} transcripts, ${Math.round(result.bytes / 1e6)} MB`
        )
      }
    } catch (error) {
      console.warn('[aux-transcripts] sweep failed:', error)
    } finally {
      delay = nextAuxSweepDelay(delay, removed)
      schedule(delay)
    }
  }

  schedule(FIRST_DELAY_MS)
  return () => {
    stopped = true
    if (timer) {
      clearTimeout(timer)
    }
  }
}
