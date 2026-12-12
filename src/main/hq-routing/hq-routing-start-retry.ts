// Custom build (hq-fix-start-retry, owner 11.12): a «Codex: починить» chat whose Claude never started
// (startFailed, no reply) is not a chat working on its findings. The next passes hand it the same task
// again, a few times with a pause, then put a card before the owner instead of leaving the rows silent.
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { isTextBlock } from '../../shared/native-chat/native-chat-types'
import type { HqJournalEntry, HqJournalInput } from '../../shared/hq-journal'
import {
  HQ_ROUTING_KIND,
  HQ_ROUTING_SOURCE,
  type HqRouteStartFailed
} from '../../shared/hq-routing'

export const HQ_FIX_START_RETRIES = 3
export const HQ_FIX_START_GAP_MS = 5 * 60_000
/** Fixing chats opened this far back are watched; an older one that never started was seen by now. */
const LOOK_BACK_MS = 2 * 24 * 60 * 60_000
const LAUNCH_KEY = 'routing:codex-fix:'
const RETRY_KEY = 'routing:codex-fix-retry:'
export const HQ_FIX_MORE_KEY = 'routing:codex-fix-more:'
const MORE_KEY = HQ_FIX_MORE_KEY
const SKIP_KEY = 'routing:codex-fix-retry-skipped:'
const GAVE_UP_KEY = 'routing:codex-fix-start-failed:'

export type HqFixerStart = {
  state: 'started' | 'failed' | 'pending'
  /** The chat's first prompt — the task to hand it again. */
  prompt: string | null
  /** When the agent last produced output (assistant text, tool call); null before it. A follow-up counts as seen only after it. */
  lastAgentAt?: number | null
  /** Why (Codex 12.12): later user messages, each answered only by agent output before the next user message. */
  followUps?: { text: string; answered: boolean }[]
}

function failureKind(body: AgentJournalRenderItem['body']): string | null {
  if (body.kind !== 'status') {
    return null
  }
  const failure = (body as { failure?: { kind?: unknown } }).failure
  return typeof failure?.kind === 'string' ? failure.kind : null
}

/** Both start failures of the native journal: Claude never reached the chat, or exited before it was ready. */
function isStartFailure(kind: string | null): boolean {
  return kind === 'startFailed' || kind === 'providerStartFailed'
}

/** Why (Codex 12.12): only what the model itself produced proves it worked on a message. A turn row opens on
 *  the message's echo and stays even when the turn fails (expired login, no start); system and reasoning
 *  rows, or an empty assistant message, are not work either. */
function isAgentOutput(body: AgentJournalRenderItem['body']): boolean {
  if (body.kind === 'tool-call') {
    return true
  }
  return (
    body.kind === 'message' &&
    body.role === 'assistant' &&
    body.blocks.some((block) => !isTextBlock(block) || block.text.trim() !== '')
  )
}

/** Started once the agent produced output; failed when a start failure is the last word after the last prompt. */
export function hqFixerStartOf(items: readonly AgentJournalRenderItem[]): HqFixerStart {
  const sorted = items.toSorted(
    (a, b) => a.sequence - b.sequence || (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0)
  )
  let prompt: string | null = null
  let failedSinceLastPrompt = false
  let lastAgentAt: number | null = null
  const followUps: { text: string; answered: boolean }[] = []
  /** The follow-up the chat's latest user message is; null while that message is the first prompt. */
  let latest: { text: string; answered: boolean } | null = null
  for (const item of sorted) {
    const { body } = item
    if (body.kind === 'message' && body.role === 'user') {
      const text = body.blocks
        .filter(isTextBlock)
        .map((block) => block.text)
        .join('\n')
      if (prompt === null) {
        prompt = text
        latest = null
      } else {
        latest = { text, answered: false }
        followUps.push(latest)
      }
      failedSinceLastPrompt = false
      continue
    }
    if (isAgentOutput(body)) {
      lastAgentAt = Math.max(lastAgentAt ?? 0, item.observedAt)
      // Why (Codex P2 12.12): output answers the message its turn took up — the latest one. A follow-up stopped
      // or failed before any output stays unanswered when a later message gets the reply.
      if (latest) {
        latest.answered = true
      }
      continue
    }
    if (isStartFailure(failureKind(body))) {
      failedSinceLastPrompt = true
    }
  }
  if (lastAgentAt !== null) {
    return { state: 'started', prompt, lastAgentAt, followUps }
  }
  return { state: failedSinceLastPrompt ? 'failed' : 'pending', prompt, lastAgentAt }
}

export type HqFixStartRetryDeps = {
  list: (query: { kind: string; source: string; since: number; limit: number }) => HqJournalEntry[]
  record: (inputs: HqJournalInput[]) => void
  findingsById: (ids: readonly string[]) => HqJournalEntry[]
  fixerStart: (sessionId: string) => Promise<HqFixerStart | null>
  redeliver: (sessionId: string, prompt: string) => Promise<boolean>
  /** The task for the chat now: today's level, the open findings. Null (with why) when it cannot be built. */
  buildPrompt?: (
    launch: HqJournalEntry,
    findings: HqJournalEntry[]
  ) => Promise<{ prompt: string } | { skip: string }>
  log: (message: string) => void
  /** Project autonomy now: a project whose fixing level fell to 0 is not handed the task again. */
  allowed?: (project: string) => boolean
  /** Only fixing chats holding one of these findings (a Fix now on one report); all when absent. */
  scope?: ReadonlySet<string>
}

function row(
  launch: HqJournalEntry,
  title: string,
  needs: string,
  dedupeKey: string,
  at: number
): HqJournalInput {
  return {
    at,
    workspace: launch.workspace,
    kind: HQ_ROUTING_KIND.action,
    project: launch.project,
    address: launch.address,
    sessionId: launch.sessionId,
    personId: null,
    title,
    body: launch.body,
    needs,
    status: needs === 'nobody' ? 'done' : 'open',
    replyTo: null,
    refKind: launch.sessionId ? 'session' : null,
    refId: launch.sessionId,
    source: HQ_ROUTING_SOURCE,
    dedupeKey
  }
}

/** The fixing chats that never started, each handed its task again when due; dry runs only look. */
export async function hqRetryStartFailed(
  deps: HqFixStartRetryDeps,
  now: number,
  limit: number,
  dryRun: boolean,
  /** The report's Fix now also lists chats whose start is not confirmed yet. */
  includePending = false
): Promise<HqRouteStartFailed[]> {
  const rows = deps.list({
    kind: HQ_ROUTING_KIND.action,
    source: HQ_ROUTING_SOURCE,
    since: now - LOOK_BACK_MS,
    limit
  })
  const retries = new Map<string, number[]>()
  const gaveUp = new Set<string>()
  // Why (Codex 12.12): findings handed to a chat later ride on it too — its start decides theirs.
  const more = new Map<string, { ids: string[]; at: number }[]>()
  for (const entry of rows) {
    const key = entry.dedupeKey ?? ''
    if (entry.sessionId && key.startsWith(MORE_KEY)) {
      more.set(entry.sessionId, [
        ...(more.get(entry.sessionId) ?? []),
        { ids: (entry.body ?? '').split('\n').filter(Boolean), at: entry.at }
      ])
    }
    if (entry.sessionId && key.startsWith(RETRY_KEY)) {
      retries.set(entry.sessionId, [...(retries.get(entry.sessionId) ?? []), entry.at])
    } else if (entry.sessionId && key.startsWith(GAVE_UP_KEY)) {
      gaveUp.add(entry.sessionId)
    }
  }
  const launches = rows.filter(
    (entry) => entry.sessionId && entry.address && entry.dedupeKey?.startsWith(LAUNCH_KEY)
  )
  const out: HqRouteStartFailed[] = []
  for (const launch of launches) {
    const sessionId = launch.sessionId ?? ''
    const ids = [
      ...new Set([
        ...(launch.body ?? '').split('\n').filter(Boolean),
        ...(more.get(sessionId) ?? []).flatMap((group) => group.ids)
      ])
    ]
    if (deps.scope && !ids.some((id) => deps.scope?.has(id))) {
      continue
    }
    // Why: findings the chat (or the owner) already closed need no second start.
    const openFindings = deps.findingsById(ids).filter((finding) => finding.status === 'open')
    if (openFindings.length === 0) {
      continue
    }
    const start = await deps.fixerStart(sessionId).catch(() => null)
    if (start?.state === 'started') {
      // Why (Codex 12.12): an earlier reply says nothing about a follow-up; it is seen once the agent wrote after it.
      if (includePending) {
        // Why (Codex 12.12): an agent row from an earlier turn proves nothing; the follow-up that names
        // the finding must be in the chat's journal with an agent row after it.
        const answered = (id: string) =>
          (start.followUps ?? []).some((f) => f.answered && f.text.includes(`- ${id} ·`))
        const unseen = (more.get(sessionId) ?? [])
          .flatMap((group) => group.ids)
          .filter((id) => !answered(id))
        const stillOpen = deps
          .findingsById(unseen)
          .filter((finding) => finding.status === 'open')
          .map((finding) => finding.id)
        if (stillOpen.length > 0) {
          out.push({
            project: launch.project ?? '',
            address: launch.address,
            sessionId,
            findings: stillOpen,
            attempts: retries.get(sessionId)?.length ?? 0,
            state: 'unconfirmed',
            nextAt: null
          })
        }
      }
      continue
    }
    // Why (Codex 12.12): «not started» and «may not be resent» are two things — a chat that is still starting,
    // cannot be read, or sits in a project now at level 0 stays listed, so Fix now keeps its report open.
    if (start?.state !== 'failed' || (deps.allowed && !deps.allowed(launch.project ?? ''))) {
      if (includePending) {
        out.push({
          project: launch.project ?? '',
          address: launch.address,
          sessionId,
          findings: ids,
          attempts: retries.get(sessionId)?.length ?? 0,
          state: 'unconfirmed',
          nextAt: null
        })
      }
      continue
    }
    const tried = retries.get(sessionId) ?? []
    const base = {
      project: launch.project ?? '',
      address: launch.address,
      sessionId,
      findings: ids,
      attempts: tried.length
    }
    if (tried.length >= HQ_FIX_START_RETRIES) {
      if (!dryRun && !gaveUp.has(sessionId)) {
        deps.record([
          row(
            launch,
            `Codex: the fixing chat on ${launch.address} did not start after ${tried.length} ${tried.length === 1 ? 'retry' : 'retries'} — open it and resend the task?`,
            'owner:decide',
            `${GAVE_UP_KEY}${sessionId}`,
            now
          )
        ])
        deps.log(`routing: ${launch.address} did not start after ${tried.length} retries`)
      }
      out.push({ ...base, state: 'gave_up', nextAt: null })
      continue
    }
    const nextAt = Math.max(launch.at, ...tried) + HQ_FIX_START_GAP_MS
    if (now < nextAt) {
      out.push({ ...base, state: 'waiting', nextAt })
      continue
    }
    if (dryRun) {
      out.push({ ...base, state: 'due', nextAt })
      continue
    }
    // Why (Codex 12.12): the old prompt carries the old level; the task is built again for today's one.
    const built = deps.buildPrompt
      ? await deps.buildPrompt(launch, openFindings).catch((): { skip: string } => ({
          skip: 'the prompt could not be built'
        }))
      : start.prompt
        ? { prompt: start.prompt }
        : { skip: 'the chat has no first prompt' }
    if ('skip' in built) {
      if (!dryRun) {
        deps.record([
          row(
            launch,
            `Codex: retry for ${launch.address} skipped — ${built.skip}`,
            'nobody',
            `${SKIP_KEY}${sessionId}`,
            now
          )
        ])
        deps.log(`routing: ${launch.address} retry skipped: ${built.skip}`)
      }
      out.push({ ...base, state: 'waiting', nextAt: now + HQ_FIX_START_GAP_MS })
      continue
    }
    // Why (Codex 12.12): the build waited on reads; a chat that began meanwhile is not sent the task twice.
    const again = (await deps.fixerStart(sessionId).catch(() => null))?.state
    if (again !== 'failed') {
      if (includePending && again !== 'started') {
        out.push({ ...base, state: 'unconfirmed', nextAt: null })
      }
      continue
    }
    const attempt = tried.length + 1
    // Why: the attempt counts even when the send is refused, so a chat that cannot take input still ends in a card.
    deps.record([
      row(
        launch,
        `Codex: the fixing chat on ${launch.address} did not start — task sent again (${attempt}/${HQ_FIX_START_RETRIES})`,
        'nobody',
        `${RETRY_KEY}${sessionId}:${attempt}`,
        now
      )
    ])
    const sent = await deps.redeliver(sessionId, built.prompt).catch(() => false)
    deps.log(
      `routing: ${launch.address} did not start; retry ${attempt} ${sent ? 'sent' : 'refused'}`
    )
    out.push({
      ...base,
      attempts: attempt,
      state: 'retried',
      nextAt: now + HQ_FIX_START_GAP_MS
    })
  }
  return out
}
