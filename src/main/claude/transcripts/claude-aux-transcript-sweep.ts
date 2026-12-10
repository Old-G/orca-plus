// Custom build (aux-transcripts): Orca+'s own short `claude -p` runs (chat names, effort pick, HQ
// checks) each left a transcript in ~/.claude/projects — ~11k files, ~1.9 GB, read by nobody: the
// answer is the run's stdout. New runs pass --no-session-persistence; this removes the ones already
// written, and any an older CLI still writes. People's chats are never matched: a file goes only
// when its first prompt starts with one of Orca+'s own fixed prompt openings below.
import { open, readdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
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
  // hq-today/hq-ledger-drafts.ts
  'A conversation in a direct message ',
  'A conversation in a Slack thread ',
  // shared/hq-reply-owner-talk.ts
  'An AI chat working on a task asked a person',
  // hq-today/hq-slack-intake-suggest.ts, shared/hq-router-model.ts
  'You route a Slack message the user wants',
  "You route a message to one of an engineering manager's open AI chats",
  // shared/hq-reply-routing.ts
  'A chat asked a person something; the person answered',
  // hq-today/hq-ledger-promises.ts
  "The user's own messages to colleagues, today is",
  // hq-today/hq-ledger-guess.ts, hq-today/hq-intake-decide.ts
  'A new conversation started in ',
  // shared/hq-mr-watch.ts
  'Which GitLab repository holds the code of this project',
  // shared/hq-clickup-triage.ts
  'Ты разбираешь изменения в задачах ClickUp'
]

// The first prompt sits in the first few hundred bytes (after the session-owner and route lines).
const HEAD_BYTES = 8192
// A run still writing is never touched.
export const AUX_SWEEP_MIN_AGE_MS = 60 * 60 * 1000
const FIRST_PROMPT = /"content":(?:"|\[\{"type":"text","text":")/

// The file's text is JSON: quotes, backslashes and newlines in an opening are escaped there.
const ESCAPED_OPENINGS = AUX_PROMPT_OPENINGS.map((opening) => JSON.stringify(opening).slice(1, -1))

/** True when the transcript's first prompt is one of Orca+'s own throwaway runs. */
export function isAuxTranscriptHead(head: string): boolean {
  const match = FIRST_PROMPT.exec(head)
  if (!match) {
    return false
  }
  const prompt = head.slice(match.index + match[0].length)
  return ESCAPED_OPENINGS.some((opening) => prompt.startsWith(opening))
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

async function listDir(path: string): Promise<{ name: string; dir: boolean; file: boolean }[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true })
    return entries.map((e) => ({ name: e.name, dir: e.isDirectory(), file: e.isFile() }))
  } catch {
    return []
  }
}

export type AuxSweepResult = { checked: number; removed: number; bytes: number }

/** Removes `<root>/<project>/<session>.jsonl` files of Orca+'s own runs, changed in [since, now - minAge]. */
export async function sweepClaudeAuxTranscripts(input: {
  roots: readonly string[]
  since: number
  now: number
  minAgeMs?: number
  /** Yields between files so a first pass over tens of thousands never blocks the main process. */
  pause?: () => Promise<void>
}): Promise<AuxSweepResult> {
  const until = input.now - (input.minAgeMs ?? AUX_SWEEP_MIN_AGE_MS)
  const result: AuxSweepResult = { checked: 0, removed: 0, bytes: 0 }
  // Account homes share one `projects` folder through symlinks; each real folder is walked once.
  const roots = new Set<string>()
  for (const root of input.roots) {
    const real = await realpath(root).catch(() => null)
    if (real) {
      roots.add(real)
    }
  }
  for (const root of roots) {
    for (const project of await listDir(root)) {
      if (!project.dir) {
        continue
      }
      const folder = join(root, project.name)
      for (const entry of await listDir(folder)) {
        if (!entry.file || !entry.name.endsWith('.jsonl')) {
          continue
        }
        const path = join(folder, entry.name)
        try {
          const info = await stat(path)
          if (info.mtimeMs < input.since || info.mtimeMs > until) {
            continue
          }
          result.checked += 1
          if (isAuxTranscriptHead(await readHead(path))) {
            await unlink(path)
            result.removed += 1
            result.bytes += info.size
          }
        } catch {
          // Gone or unreadable meanwhile: the next pass sees it again or not at all.
        }
        if (input.pause && result.checked % 200 === 0) {
          await input.pause()
        }
      }
    }
  }
  return result
}

const FIRST_DELAY_MS = 5 * 60 * 1000
const EVERY_MS = 24 * 60 * 60 * 1000

/** Sweeps 5 minutes after start and then daily; each pass only reads files changed since the last. */
export function startClaudeAuxTranscriptSweep(deps: {
  roots: () => readonly string[]
  statePath: () => string
  now?: () => number
}): () => void {
  const now = deps.now ?? Date.now
  let running = false
  const pass = async (): Promise<void> => {
    if (running) {
      return
    }
    running = true
    try {
      const statePath = deps.statePath()
      const saved = await readFile(statePath, 'utf8')
        .then((text) => Number(JSON.parse(text).checkedThrough))
        .catch(() => 0)
      const at = now()
      const result = await sweepClaudeAuxTranscripts({
        roots: deps.roots(),
        since: Number.isFinite(saved) ? saved : 0,
        now: at,
        pause: () => new Promise((resolve) => setImmediate(resolve))
      })
      await writeFile(
        statePath,
        JSON.stringify({ checkedThrough: at - AUX_SWEEP_MIN_AGE_MS, ...result })
      )
      if (result.removed > 0) {
        console.info(
          `[aux-transcripts] removed ${result.removed} of ${result.checked} transcripts, ${Math.round(result.bytes / 1e6)} MB`
        )
      }
    } catch (error) {
      console.warn('[aux-transcripts] sweep failed:', error)
    } finally {
      running = false
    }
  }
  const first = setTimeout(() => void pass(), FIRST_DELAY_MS)
  const daily = setInterval(() => void pass(), EVERY_MS)
  first.unref?.()
  daily.unref?.()
  return () => {
    clearTimeout(first)
    clearInterval(daily)
  }
}
