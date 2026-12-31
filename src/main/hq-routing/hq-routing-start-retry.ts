// Custom build (hq-fix-start-retry, owner 11.12): a «Codex: починить» chat whose Claude never started
// (startFailed, no reply) is not a chat working on its findings. The next passes hand it the same task
// again, a few times with a pause, then put a card before the owner instead of leaving the rows silent.
import { hqNamesFinding, type HqFixerStart } from './hq-fixer-start'
import type { HqJournalEntry, HqJournalInput } from '../../shared/hq-journal'
import {
  HQ_ROUTING_KIND,
  HQ_ROUTING_SOURCE,
  type HqRouteStartFailed
} from '../../shared/hq-routing'

export { hqFixerStartOf, type HqFixerStart } from './hq-fixer-start'

export const HQ_FIX_START_RETRIES = 3
export const HQ_FIX_START_GAP_MS = 5 * 60_000
/** Fixing chats opened this far back are watched; an older one that never started was seen by now. */
const LOOK_BACK_MS = 2 * 24 * 60 * 60_000
export const HQ_FIX_LAUNCH_KEY = 'routing:codex-fix:'
const LAUNCH_KEY = HQ_FIX_LAUNCH_KEY
const RETRY_KEY = 'routing:codex-fix-retry:'
export const HQ_FIX_MORE_KEY = 'routing:codex-fix-more:'
const MORE_KEY = HQ_FIX_MORE_KEY
const SKIP_KEY = 'routing:codex-fix-retry-skipped:'
const RELEASED_KEY = 'routing:codex-fix-released:'
const GAVE_UP_KEY = 'routing:codex-fix-start-failed:'

/** `release`: findings this chat must not take any more (in an open MR, or not known). */
export type HqFixRetryTask = ({ prompt: string } | { skip: string }) & { release?: string[] }

export type HqFixStartRetryDeps = {
  list: (query: {
    kind: string
    source: string
    since?: number
    address?: string
    limit: number
  }) => HqJournalEntry[]
  record: (inputs: HqJournalInput[]) => void
  findingsById: (ids: readonly string[]) => HqJournalEntry[]
  fixerStart: (sessionId: string, findings?: readonly string[]) => Promise<HqFixerStart | null>
  redeliver: (sessionId: string, prompt: string) => Promise<boolean>
  /** The task for the chat now: today's level, the open findings. Null (with why) when it cannot be built. */
  buildPrompt?: (launch: HqJournalEntry, findings: HqJournalEntry[]) => Promise<HqFixRetryTask>
  /** Takes findings back from a chat that never started: routing decides about them again. */
  release?: (findingIds: readonly string[], address: string) => void
  log: (message: string) => void
  /** Project autonomy now: a project whose fixing level fell to 0 is not handed the task again. */
  allowed?: (project: string) => boolean
  /** Only fixing chats holding one of these findings (a Fix now on one report), however old; all when absent. */
  scope?: ReadonlySet<string>
}

function row(
  launch: HqJournalEntry,
  title: string,
  needs: string,
  dedupeKey: string,
  at: number,
  body = launch.body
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
    body,
    needs,
    status: needs === 'nobody' ? 'done' : 'open',
    replyTo: null,
    refKind: launch.sessionId ? 'session' : null,
    refId: launch.sessionId,
    source: HQ_ROUTING_SOURCE,
    dedupeKey
  }
}

/** Why (Codex 12.12, 31.12): one proof that a finding was begun — the turn of a message naming it has agent output.
 *  A chat that answered something else, or whose message was not found, leaves it unconfirmed. */
function notBegun(start: HqFixerStart, ids: readonly string[]): string[] {
  const messages = [
    ...(start.prompt !== null && start.firstAnswered !== undefined
      ? [{ text: start.prompt, answered: start.firstAnswered }]
      : []),
    ...(start.followUps ?? [])
  ]
  return ids.filter((id) => !messages.some((m) => m.answered && hqNamesFinding(m.text, id)))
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
  const { scope } = deps
  const query = { kind: HQ_ROUTING_KIND.action, source: HQ_ROUTING_SOURCE, limit }
  const taken = scope
    ? deps.findingsById([...scope]).filter((row) => row.status === 'open' && row.address)
    : []
  // Why by thread (Codex 31.12): past the look-back a chat left the list, and its report closed as if it had answered.
  const rows = scope
    ? [...new Set(taken.flatMap((row) => row.address ?? []))].flatMap((address) =>
        deps.list({ ...query, address })
      )
    : deps.list({ ...query, since: now - LOOK_BACK_MS })
  const retries = new Map<string, number[]>()
  const gaveUp = new Set<string>()
  // Why (Codex 12.12): findings handed to a chat later ride on it too — its start decides theirs.
  const more = new Map<string, { ids: string[]; at: number }[]>()
  // Why by session (Codex 23.12): a replacement chat may sit on the same address; what this one gave back is not its again.
  const released = new Map<string, number>()
  for (const entry of rows) {
    const key = entry.dedupeKey ?? ''
    if (entry.sessionId && key.startsWith(MORE_KEY)) {
      more.set(entry.sessionId, [
        ...(more.get(entry.sessionId) ?? []),
        { ids: (entry.body ?? '').split('\n').filter(Boolean), at: entry.at }
      ])
    }
    if (entry.sessionId && key.startsWith(RELEASED_KEY)) {
      for (const id of (entry.body ?? '').split('\n').filter(Boolean)) {
        const item = `${entry.sessionId} ${id}`
        released.set(item, Math.max(entry.at, released.get(item) ?? 0))
      }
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
  const held = new Set<string>()
  for (const launch of launches) {
    const sessionId = launch.sessionId ?? ''
    const ids = [
      ...new Set(
        [
          { ids: (launch.body ?? '').split('\n').filter(Boolean), at: launch.at },
          ...(more.get(sessionId) ?? [])
        ].flatMap((group) =>
          group.ids.filter((id) => group.at >= (released.get(`${sessionId} ${id}`) ?? 0))
        )
      )
    ]
    if (scope && !ids.some((id) => scope.has(id))) {
      continue
    }
    // Why: findings the chat (or the owner) already closed need no second start.
    const openFindings = deps
      .findingsById(ids)
      // Why (codex-fix-skip): a finding taken back from this chat is not its to retry.
      .filter((finding) => finding.status === 'open' && finding.address === launch.address)
    if (openFindings.length === 0) {
      continue
    }
    const watched = openFindings.map((row) => row.id).filter((id) => !scope || scope.has(id))
    if (watched.length === 0) {
      continue
    }
    for (const id of watched) {
      held.add(id)
    }
    const start = await deps
      .fixerStart(sessionId, includePending ? watched : undefined)
      .catch(() => null)
    if (start?.state === 'started') {
      if (includePending) {
        const unseen = notBegun(start, watched)
        if (unseen.length > 0) {
          out.push({
            project: launch.project ?? '',
            address: launch.address,
            sessionId,
            findings: unseen,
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
          nextAt: null,
          ...(start?.state === 'failed' ? { failed: true } : {})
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
    const giveBack = (findingIds: readonly string[]): void => {
      base.findings = ids.filter((id) => !findingIds.includes(id))
      deps.release?.(findingIds, launch.address ?? '')
      deps.record([
        row(
          launch,
          `Codex: ${findingIds.length} ${findingIds.length === 1 ? 'finding' : 'findings'} of ${launch.address} back to routing — the chat never started`,
          'nobody',
          `${RELEASED_KEY}${sessionId}:${now}`,
          now,
          findingIds.join('\n')
        )
      ])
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
      ? await deps.buildPrompt(launch, openFindings).catch((): HqFixRetryTask => ({
          skip: 'the prompt could not be built'
        }))
      : start.prompt
        ? { prompt: start.prompt }
        : { skip: 'the chat has no first prompt' }
    const release = built.release ?? []
    if ('skip' in built) {
      // Why: a chat that began meanwhile works from its first task and keeps its findings.
      if (
        release.length > 0 &&
        (await deps.fixerStart(sessionId).catch(() => null))?.state === 'failed'
      ) {
        giveBack(release)
      }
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
    const again = await deps
      .fixerStart(sessionId, includePending ? watched : undefined)
      .catch(() => null)
    if (again?.state !== 'failed') {
      const unseen = again?.state === 'started' ? notBegun(again, watched) : watched
      if (includePending && unseen.length > 0) {
        out.push({ ...base, findings: unseen, state: 'unconfirmed', nextAt: null })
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
    // Why: before the send — a finding left out of the task and still on the chat would look taken for good.
    if (release.length > 0) {
      giveBack(release)
    }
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
  // Why: with no launch on record nothing says which chat to ask, so nothing says the work began.
  for (const row of includePending ? taken.filter(({ id }) => !held.has(id)) : []) {
    out.push({
      project: row.project ?? '',
      address: row.address,
      sessionId: '',
      findings: [row.id],
      attempts: 0,
      state: 'unconfirmed',
      nextAt: null
    })
  }
  return out
}
