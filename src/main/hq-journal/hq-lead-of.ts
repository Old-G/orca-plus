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
  let sessionId = deps.liveSessionOf?.(start) ?? start
  // Why: a Lead line can name a session the thread has since moved past without a recorded handoff;
  // the one open chat on the Lead's thread is the Lead then.
  if (open && !open.has(sessionId)) {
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

export type HqLeadSuccessorDeps = HqLeadOfDeps & {
  /** The chat that launched a chat, by its «launch» link; null when none is known. */
  launchedBy?: (sessionId: string) => string | null
  /** The chat's role; only a Lead or sub-Lead is handed over, so a plain launcher is never redirected. */
  roleOf?: (sessionId: string) => string | null
  /** Custom build (T12): the Lead `orca hq reassign` last moved this Lead's chats to (by any of its
   *  names: thread address, session ids); null when none did. */
  reassignedTo?: (lead: readonly string[]) => { lead: string; sessionId: string } | null
}

const MAX_REASSIGN_HOPS = 8

/** A chat that once led a plan: its session (the one a message named) and its thread. */
export type HqLeadSuccessorAsk = { sessionId: string; address: string | null }

/**
 * Custom build (hq-lead-successor, R3a 29.11): the Lead that took over from `ask`'s chat, so a message on
 * the old Lead's address reaches the new one without `orca hq reassign`. The plan file decides, as for
 * `orca hq lead`: a plan whose `Lead chat:` line now names another chat and keeps the old one as
 * «(was: …)», or names a Lead the old one launched while the plan still mentions it. Null — and the
 * message goes as before — while any plan still names the old chat as its Lead, when no plan names a
 * successor, or when plans name different ones and none of them alone is open.
 */
export function createHqLeadSuccessor(
  deps: HqLeadSuccessorDeps
): (ask: HqLeadSuccessorAsk) => Promise<HqLeadResult | null> {
  return async (ask) => {
    const tokens = [ask.address, ask.sessionId, ask.sessionId.slice(0, SHORT_ID)].filter(
      (token): token is string => Boolean(token)
    )
    const self = new Set([ask.sessionId, deps.liveSessionOf?.(ask.sessionId) ?? ask.sessionId])
    const plans = await deps.plans()
    const open = deps.openTabs?.() ?? null
    const refs = plans.map((plan) => ({ plan, ref: hqPlanLeadRefs(plan.file, plan.text)[0] }))
    // Why every id of its thread: a plan may name the Lead by an earlier chat on the same address.
    const aliases = new Set([...tokens, ...chatTokens(deps, ask.sessionId)])
    // Why: a chat a plan names as its Lead now still leads; its messages stay with it.
    if (refs.some(({ ref }) => ref?.current.some((word) => aliases.has(word)))) {
      return null
    }
    const was: HqLeadResult[] = []
    const launched: HqLeadResult[] = []
    for (const { plan, ref } of refs) {
      if (!ref) {
        continue
      }
      const lead = resolvePlanLead(deps, plan, ref.current, open)
      if (!lead || self.has(lead.sessionId)) {
        continue
      }
      if (ref.was.some((word) => tokens.includes(word))) {
        was.push(lead)
      } else if (
        ['lead', 'sublead'].includes(deps.roleOf?.(ask.sessionId) ?? '') &&
        tokens.some((token) => holds(plan.text, token)) &&
        deps.launchedBy?.(lead.handedOffFrom ?? lead.sessionId) === ask.sessionId
      ) {
        launched.push(lead)
      }
    }
    // Why this order (T12, 02.12): a plan that keeps the old Lead as «(was: …)» says who took over; so
    // does `orca hq reassign --from <old> --to <new>`; a Lead the old one launched is only a guess — on
    // 02.12 it took the Штаб for the successor and gave the Штаб its own letter back.
    return (
      hqOneLead(was) ??
      hqReassignedLead(deps, ask, self, refs, open) ??
      hqOneLead(dedupe([...was, ...launched]))
    )
  }
}

function dedupe(leads: readonly HqLeadResult[]): HqLeadResult[] {
  return leads.filter(
    (lead, index) => leads.findIndex((other) => other.sessionId === lead.sessionId) === index
  )
}

/** The one Lead of `found` (deduped), else the one of them open; null when none or still ambiguous. */
function hqOneLead(found: readonly HqLeadResult[]): HqLeadResult | null {
  const leads = dedupe(found)
  if (leads.length <= 1) {
    return leads[0] ?? null
  }
  const open = leads.filter((lead) => lead.open === true)
  return open.length === 1 ? open[0] : null
}

/** Custom build (T12): the end of the old Lead's reassign chain (old → new → newer…), live after handoffs. */
function hqReassignedLead(
  deps: HqLeadSuccessorDeps,
  ask: HqLeadSuccessorAsk,
  self: ReadonlySet<string>,
  refs: readonly { plan: HqPlanText; ref: ReturnType<typeof hqPlanLeadRefs>[number] | undefined }[],
  open: ReadonlySet<string> | null
): HqLeadResult | null {
  if (!deps.reassignedTo) {
    return null
  }
  const namesOf = (sessionId: string, address: string | null): string[] => [
    ...new Set([
      ...(address ? [address] : []),
      sessionId,
      ...(address ? deps.listSessionsByAddress(address).map((s) => s.sessionId) : [])
    ])
  ]
  let names = namesOf(ask.sessionId, ask.address)
  let found: { sessionId: string; address: string | null } | null = null
  const seen = new Set(names)
  for (let hop = 0; hop < MAX_REASSIGN_HOPS; hop += 1) {
    const next = deps.reassignedTo(names)
    if (!next || seen.has(next.lead)) {
      break
    }
    const address = next.lead.includes('/') ? next.lead : null
    const onThread = address ? deps.listSessionsByAddress(address)[0]?.sessionId : undefined
    const start = next.sessionId || onThread || next.lead
    let sessionId = deps.liveSessionOf?.(start) ?? start
    const thread = deps.getSession(sessionId)?.address ?? address
    // Why: a Lead relaunched on its thread without a recorded handoff; its one open chat leads now.
    if (open && !open.has(sessionId) && thread) {
      const ends = [
        ...new Set(
          deps
            .listSessionsByAddress(thread)
            .map((s) => deps.liveSessionOf?.(s.sessionId) ?? s.sessionId)
        )
      ].filter((id) => open.has(id))
      if (ends.length === 1) {
        sessionId = ends[0]
      }
    }
    found = { sessionId, address: deps.getSession(sessionId)?.address ?? thread }
    names = namesOf(sessionId, found.address)
    for (const name of names) {
      seen.add(name)
    }
  }
  if (!found || self.has(found.sessionId)) {
    return null
  }
  const lead = found
  const tokens = [lead.address, lead.sessionId, lead.sessionId.slice(0, SHORT_ID)].filter(
    (token): token is string => Boolean(token)
  )
  const plan = refs.find(({ ref }) => ref?.current.some((word) => tokens.includes(word)))?.plan
  return {
    plan: plan?.file ?? '',
    address: lead.address,
    sessionId: lead.sessionId,
    open: open ? open.has(lead.sessionId) : null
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
