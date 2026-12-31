// Custom build (hq-lead-of, A1 28.11): the Lead of a chat's plan, so a worker never looks the address up.
// The plan file is the source of truth (skill lead): its `Lead chat:` line names the Lead now — the
// handover sweep and `orca hq reassign` rewrite it — and a handoff on the Lead's own thread is followed
// to the chat that continues it. A chat's plan is the one in HQ/runs that names the chat in a row.
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { HqSession } from '../../shared/hq-journal'
import type { HqLeadResult } from '../../shared/hq-lead-of'
import { hqPlanLeadRefs } from './hq-lead-plan-line'

export type HqPlanText = { file: string; text: string; mtimeMs: number }

export type HqLeadOfDeps = {
  /** Every plan in HQ/runs (`*.md` at its top), newest first. */
  plans: () => Promise<HqPlanText[]>
  getSession: (sessionId: string) => HqSession | null
  listSessionsByAddress: (address: string) => HqSession[]
  liveSessionOf?: (sessionId: string) => string
  deliverySession?: (sessionId: string) => string | null
  reportParent?: (sessionId: string) => { sessionId: string; at: number } | null
  /** The chats with a tab open; null when they could not be read. */
  openTabs?: () => ReadonlySet<string> | null
}

export type HqLeadOfAsk = {
  /** The asking chat; its plan is found by its address or session id. */
  sessionId: string | null
  /** A plan file name in HQ/runs (with or without `.md`), or its path. */
  plan?: string
}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHORT_ID = 8

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** True when `text` holds `token` as a whole word: an address, a session id or its first 8 characters. */
function holds(text: string, token: string): boolean {
  return new RegExp(`(?:^|[^\\w/-])${escape(token)}(?![\\w/-])`).test(text)
}

function planName(plan: string): string {
  const base = plan.split('/').pop() ?? plan
  return base.endsWith('.md') ? base : `${base}.md`
}

/** Reads every plan of `<hq>/runs`, newest first. */
export async function hqReadPlanTexts(hqPath: string): Promise<HqPlanText[]> {
  const runs = join(hqPath, 'runs')
  const listed = await readdir(runs).catch((error: unknown) => {
    throw new Error(`HQ plans not read from ${runs}: ${String(error)}`)
  })
  const names = listed.filter((name) => name.endsWith('.md'))
  const plans: HqPlanText[] = []
  for (const file of names) {
    const path = join(runs, file)
    const [text, info] = await Promise.all([readFile(path, 'utf8'), stat(path)])
    plans.push({ file, text, mtimeMs: info.mtimeMs })
  }
  return plans.sort((a, b) => b.mtimeMs - a.mtimeMs || a.file.localeCompare(b.file))
}

/** The chat a plan's Lead line names now, followed to the live end of its handoff chain. */
function resolvePlanLead(
  deps: HqLeadOfDeps,
  plan: Pick<HqPlanText, 'file'>,
  words: readonly string[],
  open: ReadonlySet<string> | null
): HqLeadResult | null {
  const named =
    words.find((word) => SESSION_ID.test(word) || deps.getSession(word) !== null) ?? null
  const address = words.find((word) => word.includes('/')) ?? null
  const onAddress = address ? deps.listSessionsByAddress(address) : []
  const start = named ?? onAddress[0]?.sessionId ?? null
  if (!start) {
    return null
  }
  const resolved = deps.deliverySession
    ? deps.deliverySession(start)
    : (deps.liveSessionOf?.(start) ?? start)
  if (!resolved) {
    return null
  }
  if (
    !named &&
    deps.deliverySession &&
    onAddress.some((s) => deps.deliverySession?.(s.sessionId) !== resolved)
  ) {
    return null
  }
  let sessionId = resolved
  // Why: a Lead line can name a session the thread has since moved past without a recorded handoff;
  // the one open chat on the Lead's thread is the Lead then.
  if (!deps.deliverySession && open && !open.has(sessionId)) {
    const ends = [
      ...new Set(onAddress.map((s) => deps.liveSessionOf?.(s.sessionId) ?? s.sessionId))
    ]
    const live = ends.filter((id) => open.has(id))
    if (live.length === 1) {
      sessionId = live[0]
    }
  }
  return {
    plan: plan.file,
    address: deps.getSession(sessionId)?.address ?? address,
    sessionId,
    open: open ? open.has(sessionId) : null,
    ...(sessionId !== start ? { handedOffFrom: start } : {})
  }
}

/**
 * Every word a plan may call this chat by: its thread address, its session id, and the ids of the other
 * chats on that thread (C2 bug 7) — a second chat on the same row (a handoff, a relaunch) shares the
 * address, while the row names the first chat's id.
 */
function chatTokens(
  deps: Pick<HqLeadOfDeps, 'getSession' | 'listSessionsByAddress'>,
  sessionId: string
): string[] {
  const address = deps.getSession(sessionId)?.address ?? null
  const ids = [
    sessionId,
    ...(address ? deps.listSessionsByAddress(address) : []).map((s) => s.sessionId)
  ]
  return [...new Set([address, ...ids, ...ids.map((id) => id.slice(0, SHORT_ID))])].filter(
    (token): token is string => Boolean(token)
  )
}

/** The chat a plan gives `sessionId`'s work to; null when no plan does. */
export type HqPlanHeir = (sessionId: string) => string | null

/**
 * Custom build (hq-lead-successor, R3a 29.11): the Lead a plan's `Lead chat:` line names now, for the chat
 * it keeps as «(was: …)». Null while a plan still names that chat as its Lead, or when plans name two.
 */
export function createHqPlanHeirs(
  deps: Omit<HqLeadOfDeps, 'openTabs' | 'reportParent' | 'liveSessionOf'> &
    Required<Pick<HqLeadOfDeps, 'liveSessionOf'>>
): () => Promise<HqPlanHeir> {
  return async () => {
    const refs = (await deps.plans()).flatMap((plan) =>
      hqPlanLeadRefs(plan.file, plan.text)
        .slice(0, 1)
        .map((ref) => ({ plan, ref }))
    )
    return (sessionId) => {
      const aliases = new Set(chatTokens(deps, sessionId))
      if (refs.some(({ ref }) => ref.current.some((word) => aliases.has(word)))) {
        return null
      }
      const words = new Set([sessionId, sessionId.slice(0, SHORT_ID)])
      const address = deps.getSession(sessionId)?.address
      const on = address ? deps.listSessionsByAddress(address) : []
      // Why: with unrelated chats on one address, nothing says which of them the plan means.
      if (address && new Set(on.map((s) => deps.liveSessionOf?.(s.sessionId))).size === 1) {
        words.add(address)
      }
      const heirs = new Map<string, string>()
      for (const { plan, ref } of refs) {
        const lead = ref.was.some((word) => words.has(word))
          ? resolvePlanLead(deps, plan, ref.current, null)
          : null
        if (lead) {
          heirs.set(lead.sessionId, lead.handedOffFrom ?? lead.sessionId)
        }
      }
      return heirs.size === 1 ? ([...heirs.values()][0] ?? null) : null
    }
  }
}

/**
 * Custom build (hq-board-own-plan, C2 bug 5): the plan file whose `Lead chat:` line names this chat as the
 * Lead now — `orca hq board` in a Lead's chat reads its own plan, not the plan of the Lead above it.
 * Newest plan wins; null when the chat leads none (a worker then goes on with `createHqLeadOf`).
 */
export function createHqLeadPlanOf(
  deps: Pick<HqLeadOfDeps, 'plans' | 'getSession' | 'listSessionsByAddress'>
): (sessionId: string | null | undefined) => Promise<string | null> {
  return async (sessionId) => {
    if (!sessionId) {
      return null
    }
    const tokens = chatTokens(deps, sessionId)
    for (const plan of await deps.plans()) {
      const ref = hqPlanLeadRefs(plan.file, plan.text)[0]
      if (ref?.current.some((word) => tokens.includes(word))) {
        return plan.file
      }
    }
    return null
  }
}

export function createHqLeadOf(deps: HqLeadOfDeps): (ask: HqLeadOfAsk) => Promise<HqLeadResult> {
  const leadOfPlan = (plan: HqPlanText, open: ReadonlySet<string> | null): HqLeadResult => {
    const refs = hqPlanLeadRefs(plan.file, plan.text)
    if (refs.length === 0) {
      throw new Error(`Plan ${plan.file} has no «Lead chat:» line.`)
    }
    const lead = resolvePlanLead(deps, plan, refs[0].current, open)
    if (!lead) {
      throw new Error(
        `The «Lead chat:» line of ${plan.file} names no chat Orca+ knows; write the Lead's sessionId there.`
      )
    }
    return lead
  }

  return async (ask) => {
    const plans = await deps.plans()
    const open = deps.openTabs?.() ?? null
    if (ask.plan) {
      const wanted = planName(ask.plan)
      const plan = plans.find((candidate) => candidate.file === wanted)
      if (!plan) {
        throw new Error(`No plan ${wanted} in HQ/runs.`)
      }
      return leadOfPlan(plan, open)
    }
    if (!ask.sessionId) {
      throw new Error(
        'This shell has no chat session: run it inside a chat, or pass --plan <file>.'
      )
    }
    const address = deps.getSession(ask.sessionId)?.address ?? null
    const tokens = chatTokens(deps, ask.sessionId)
    const leads: HqLeadResult[] = []
    for (const plan of plans) {
      const refs = hqPlanLeadRefs(plan.file, plan.text)
      // Why: a chat its Lead line names (now or «was») leads that plan; it is no worker there.
      const leadsIt = refs.some((ref) =>
        [...ref.current, ...ref.was].some((word) => tokens.includes(word))
      )
      if (refs.length === 0 || leadsIt || !tokens.some((token) => holds(plan.text, token))) {
        continue
      }
      const lead = resolvePlanLead(deps, plan, refs[0].current, open)
      if (lead && !leads.some((known) => known.sessionId === lead.sessionId)) {
        leads.push(lead)
      }
    }
    const shown = address ?? ask.sessionId
    const parent = deps.reportParent?.(ask.sessionId)
    if (parent && parent.sessionId !== ask.sessionId) {
      const matching = leads.find((lead) => lead.sessionId === parent.sessionId)
      if (matching) {
        return matching
      }
      return {
        sessionId: parent.sessionId,
        address: deps.getSession(parent.sessionId)?.address ?? null,
        plan: null,
        open: open ? open.has(parent.sessionId) : null
      }
    }
    if (leads.length === 0) {
      throw new Error(
        `No plan in HQ/runs names this chat (${shown}) under a Lead; pass --plan <file>, or send to the Lead's sessionId from its plan's «Lead chat:» line.`
      )
    }
    // Why: a chat named in an old plan too still reports to the plan whose Lead is open.
    const openLeads = leads.filter((lead) => lead.open !== false)
    const pick = openLeads.length > 0 ? openLeads : leads
    if (pick.length > 1) {
      throw new Error(
        `Plans of different Leads name this chat (${shown}): ${pick
          .map((lead) => `${lead.plan} → ${lead.address ?? lead.sessionId} (${lead.sessionId})`)
          .join('; ')}. Pass --plan <file>, or send to the Lead's sessionId.`
      )
    }
    return pick[0]
  }
}
