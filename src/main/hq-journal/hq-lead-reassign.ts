// Custom build (hq-lead-reassign, owner 16.11): `orca hq reassign --from <Lead> [--to <chat>]` hands a
// Lead's chats to another chat. The chats hang under the new Lead in HQ+, what they send the old Lead
// goes to the new one, the plan's `Lead chat:` line names the new Lead, the new Lead gets the Lead role
// and the messages held for the old one. Only the new Lead is told: a notice starts a turn, so the moved
// chats and the old Lead get the change as a row on their threads.
// A handoff needs none of this: the new chat keeps the Lead's thread address.
// T13 (25.11): `--from none --chats …` takes chats that have no Lead (ones the owner started) under the
// new Lead; `--to none` gives such a chat back to no Lead — the undo it prints.
import {
  HQ_REASSIGN_NO_LEAD,
  type HqLeadReassignChat,
  type HqLeadReassignResult
} from '../../shared/hq-chat-links'
import { hqChatLeadRoleFromName, hqChatRoleLeads, type HqChatRole } from '../../shared/hq-chat-role'
import type { HqLiveSession } from '../../shared/hq-sessions'
import type { HqPlanLead } from './hq-lead-plan-line'
import {
  hqReassignNotices,
  hqReassignRef as refOf,
  hqReassignRows
} from './hq-lead-reassign-notices'
import {
  hqChatUnder as under,
  hqReassignCheckAsked,
  hqReassignNoLeadSides
} from './hq-lead-reassign-checks'
import { hqReassignIsOpen as isOpen } from './hq-lead-reassign-quiet'
import { closeHqOldLeadTab } from './hq-lead-reassign-close'
import { hqOpenChatsOnPlansOf, type HqPlanTexts } from './hq-lead-reassign-plan-chats'

import type { HqLeadReassign, HqLeadReassignDeps } from './hq-lead-reassign-types'
export type {
  HqLeadReassign,
  HqLeadReassignDeps,
  HqLeadReassignRequest
} from './hq-lead-reassign-types'

/** A chat and its key — its thread address, else its session id: what a handoff keeps. */
type Spot = HqLeadReassignChat & { key: string }
type Live = ReadonlyMap<string, HqLiveSession>

function strip(chat: HqLeadReassignChat): HqLeadReassignChat {
  return { address: chat.address, sessionId: chat.sessionId, name: chat.name }
}

const MAX_LIVE_READS = 5

/** The watch of the last old Lead closing after its turn — tests await it. */
let lastOldLeadClose: Promise<void> = Promise.resolve()

export function hqLastOldLeadClose(): Promise<void> {
  return lastOldLeadClose
}

export function createHqLeadReassign(deps: HqLeadReassignDeps): HqLeadReassign {
  const keyOf = (sessionId: string): string =>
    deps.pulse.getSession(sessionId)?.address ?? sessionId
  const newestOn = (key: string): string => {
    if (!key.includes('/')) {
      return key
    }
    const top = deps.pulse.listSessionsByAddress(key)[0]?.sessionId
    return top ? (deps.pulse.liveSessionOf?.(top) ?? top) : key
  }

  /** The chat a ref names: a thread's newest chat, or a session (its thread's newest when it has one). */
  const locate = (ref: string, live: Live): Spot => {
    const wanted = ref.trim()
    const byAddress = wanted.includes('/')
    const address = byAddress ? wanted : (deps.pulse.getSession(wanted)?.address ?? null)
    const sessionId = address ? newestOn(address) : wanted
    if (byAddress && sessionId === wanted) {
      throw new Error(`No chat works on ${wanted}; \`orca hq sessions --json\` lists the chats.`)
    }
    if (!address && !live.has(sessionId)) {
      throw new Error(`No chat ${wanted}; \`orca hq sessions --json\` lists the chats.`)
    }
    return {
      key: address ?? sessionId,
      address,
      sessionId,
      name: live.get(sessionId)?.name ?? deps.savedName?.(sessionId) ?? null
    }
  }

  /** Each chat line's parent line, by key; the earliest fact wins, as in HQ+'s tree. */
  const parents = (): Map<string, string> => {
    const parentOf = new Map<string, string>()
    for (const link of [...deps.chats.links().links].sort((a, b) => a.at - b.at)) {
      const child = keyOf(link.sessionId)
      const parent = keyOf(link.parentSessionId)
      if (child !== parent && !parentOf.has(child)) {
        parentOf.set(child, parent)
      }
    }
    return parentOf
  }

  /** The old Lead's chats (with no old Lead, the asked chats that have none): which move, and which
   *  stay with why. */
  const sort = (
    from: Spot | null,
    to: Spot | null,
    asked: ReadonlySet<string> | null,
    live: Live
  ) => {
    const parentOf = parents()
    // Why: sorted, so a listing and a retry read the same.
    const children = from
      ? [...parentOf.entries()]
          .filter(([, up]) => up === from.key)
          .map(([key]) => key)
          .sort()
      : [...(asked ?? [])].sort()
    hqReassignCheckAsked({
      asked,
      from: from?.key ?? null,
      children,
      leadOf: (key) => parentOf.get(key)
    })
    const moved: Spot[] = []
    const kept: HqLeadReassignResult['kept'] = []
    for (const key of children) {
      const sessionId = newestOn(key)
      const chat = live.get(sessionId)
      const spot = {
        key,
        address: key.includes('/') ? key : null,
        sessionId,
        name: chat?.name ?? null
      }
      const why =
        asked && !asked.has(key)
          ? 'not asked for'
          : to && key === to.key
            ? 'it is the new Lead'
            : to && under(parentOf, to.key, key)
              ? 'the new Lead works under it'
              : !isOpen(chat) && !asked
                ? 'closed'
                : null
      if (why) {
        kept.push({ ...strip(spot), why })
      } else {
        moved.push(spot)
      }
    }
    return { moved, kept }
  }

  /** FX2: the open chats only a plan gives the old Lead, neither moving nor under a chat that moves. */
  const leftOnPlans = (
    plans: HqPlanTexts,
    from: Spot,
    fromLead: HqPlanLead,
    to: Spot | null,
    moved: readonly Spot[],
    live: Live
  ): HqLeadReassignResult['kept'] => {
    const parentOf = parents()
    const sources = { plans, locks: deps.planChats.locks }
    const onPlans = hqOpenChatsOnPlansOf(sources, fromLead, live.values(), {
      newestOf: (ref) => {
        const newest = newestOn(ref.includes('/') ? ref : keyOf(ref))
        return deps.pulse.liveSessionOf?.(newest) ?? newest
      },
      sessionsOn: (address) =>
        deps.pulse.listSessionsByAddress(address).map((session) => session.sessionId)
    })
    return onPlans.flatMap((chat) => {
      const key = keyOf(chat.sessionId)
      const goes =
        [from.sessionId, to?.sessionId].includes(chat.sessionId) ||
        [from.key, ...(to ? [to.key] : []), ...moved.map((spot) => spot.key)].some(
          (above) => key === above || (above !== from.key && under(parentOf, key, above))
        ) ||
        // Why: a plan can lag behind an earlier move of this chat to another Lead.
        deps.chats.leadMoveOf(key, from.key) !== null
      return goes
        ? []
        : [
            {
              address: key.includes('/') ? key : null,
              sessionId: chat.sessionId,
              name: chat.name,
              why: 'not asked for, on a plan of the old Lead'
            }
          ]
    })
  }

  /** The chats now, listed again when one took a row or got a Lead while they were read: the list misses it. */
  const readLive = async (): Promise<Live> => {
    const known = (): string => JSON.stringify([deps.planChats.locks(), [...parents()]])
    for (let read = 0; read < MAX_LIVE_READS; read += 1) {
      const before = known()
      const chats = await deps.live()
      if (known() === before) {
        return new Map(chats.map((chat) => [chat.sessionId, chat]))
      }
    }
    throw new Error('Chats keep opening right now, nothing was moved; run it again.')
  }

  /** Old Leads whose tab is still to close; one that is given chats again leaves it. */
  const retiring = new Set<Spot>()

  /** The lead role a chat has, else the one its name announces. */
  const leadRoleOf = (chat: Spot): HqChatRole | null => {
    const role = deps.pulse.roleOf(chat.sessionId) ?? hqChatLeadRoleFromName(chat.name)
    return hqChatRoleLeads(role) ? role : null
  }
  const makeLead = (from: Spot | null, to: Spot, at: number): void => {
    for (const old of retiring) {
      if (old.key === to.key || old.sessionId === to.sessionId) {
        retiring.delete(old)
      }
    }
    if (!hqChatRoleLeads(deps.pulse.roleOf(to.sessionId))) {
      const role = (from && leadRoleOf(from)) ?? 'lead'
      deps.pulse.setRole({ sessionId: to.sessionId, role, at })
    }
  }

  // Why a queue (Codex 31.12): the links change before the plan is written, so a move that read the state between
  // the two left the chats with one Lead and the plan with another.
  let lastTurn: Promise<void> = Promise.resolve()
  /** Runs `work` after the turn before it; its own turn ends when it calls `done` or settles. */
  const inTurn = async <T>(work: (done: () => void) => Promise<T>): Promise<T> => {
    const before = lastTurn
    let done = (): void => {}
    lastTurn = new Promise((resolve) => (done = resolve))
    await before
    try {
      return await work(done)
    } finally {
      done()
    }
  }

  /** `written` is called once the links and the plans name the new Lead. */
  const move = async (
    caller: Parameters<HqLeadReassign['reassign']>[0],
    request: Parameters<HqLeadReassign['reassign']>[1],
    written: () => void
  ): Promise<HqLeadReassignResult> => {
    if (!deps.enabled()) {
      throw new Error('The HQ+ journal is off (Settings → Workspace → HQ+ journal).')
    }
    const scope = await deps.scope(caller)
    const { fromNone, toNone } = hqReassignNoLeadSides(request)
    const toRef = toNone ? null : request.to?.trim() || scope.sessionId
    if (!toNone && !toRef) {
      throw new Error('Name the new Lead with --to <project>/<task>|<session id>.')
    }
    // Why the plans first: a chat they name is open by the time the chats are listed. Not read matters only below.
    const plansRead =
      request.chats?.length && !fromNone
        ? (await Promise.allSettled([deps.planChats.plans()]))[0]
        : null
    const live = await readLive()
    const from = fromNone ? null : locate(request.from ?? '', live)
    const to = toRef ? locate(toRef, live) : null
    if (from && to && from.key === to.key) {
      throw new Error(`${refOf(to)} is that Lead already.`)
    }
    const asked = request.chats?.length
      ? new Set(request.chats.map((ref) => locate(ref, live).key))
      : null
    const { moved, kept } = sort(from, to, asked, live)
    // Why (C2, bug 4): `--chats` naming every chat the old Lead would hand over is the whole team too —
    // the old Lead's tab closes and the plans move, as without `--chats`.
    const team = asked && from ? sort(from, to, null, live).moved : []
    const linkedAll = team.length > 0 && team.every((chat) => asked?.has(chat.key))
    const fromLead: HqPlanLead | null = from
      ? {
          address: from.address,
          sessionIds: from.address
            ? deps.pulse.listSessionsByAddress(from.address).map((session) => session.sessionId)
            : [from.sessionId]
        }
      : null
    if (linkedAll && plansRead?.status === 'rejected') {
      throw plansRead.reason
    }
    const left =
      linkedAll && from && fromLead && plansRead?.status === 'fulfilled'
        ? leftOnPlans(plansRead.value, from, fromLead, to, moved, live)
        : []
    kept.push(...left.filter((chat) => !kept.some((had) => had.sessionId === chat.sessionId)))
    const whole = asked === null || (linkedAll && left.length === 0)
    const only = !whole && request.plans?.length ? request.plans : null
    const at = deps.now()
    // Why whole team only: with --chats part of the team stays with the old Lead, which keeps working.
    const oldLead = from ? live.get(from.sessionId) : undefined
    const closesOld =
      whole && to !== null && oldLead !== undefined && isOpen(oldLead) && !!deps.closeOldLead
    let oldLeadWaiting: number | undefined
    let oldLeadTab: HqLeadReassignResult['oldLeadTab'] = !closesOld
      ? undefined
      : request.keepOld
        ? 'kept'
        : request.dryRun
          ? 'would close'
          : undefined
    const rewrite = (dryRun: boolean): Promise<string[]> =>
      !fromLead || !to
        ? Promise.resolve([])
        : whole
          ? deps.rewritePlans(fromLead, to, at, dryRun)
          : only
            ? deps.rewritePlans(fromLead, to, at, dryRun, only)
            : Promise.resolve([])
    const result = (done: Partial<HqLeadReassignResult>): HqLeadReassignResult => ({
      dryRun: request.dryRun === true,
      from: from ? strip(from) : null,
      to: to ? strip(to) : null,
      moved: moved.map(strip),
      kept,
      plans: done.plans ?? [],
      heldHandedOver: done.heldHandedOver ?? 0,
      toldNewLead: done.toldNewLead ?? false,
      ...(done.handover ? { handover: done.handover } : {}),
      ...(oldLeadTab ? { oldLeadTab } : {}),
      ...(oldLeadWaiting ? { oldLeadWaiting } : {})
    })
    if (moved.length === 0) {
      // Why: nothing moved, so the old Lead still leads; its tab is not touched.
      oldLeadTab = undefined
      // Why (22.12): a Lead whose chats all closed left no successor; one kept open still reports to it.
      const stillLeads = kept.some(
        (chat) => chat.sessionId !== to?.sessionId && isOpen(live.get(chat.sessionId))
      )
      // Why the plans too: one naming the old Lead outranks the record, and makes a chat with no role a Lead.
      const named = asked === null && !stillLeads ? await rewrite(true) : null
      if (!from || !to || !named || (!leadRoleOf(from) && named.length === 0)) {
        return result({})
      }
      if (!request.dryRun) {
        deps.chats.recordHandover({
          fromLead: from.key,
          toLead: to.key,
          toSessionId: to.sessionId,
          at
        })
        makeLead(from, to, at)
      }
      return result({ handover: true, plans: request.dryRun ? named : await rewrite(false) })
    }
    if (request.dryRun) {
      return result({ plans: await rewrite(true) })
    }

    for (const chat of moved) {
      deps.chats.moveLead({
        chat: chat.key,
        sessionId: chat.sessionId,
        fromLead: from?.key ?? HQ_REASSIGN_NO_LEAD,
        toLead: to?.key ?? HQ_REASSIGN_NO_LEAD,
        toSessionId: to?.sessionId ?? '',
        at,
        whole
      })
    }
    if (to) {
      makeLead(from, to, at)
    }
    // Why: a team moved in part leaves the plan with the old Lead; the forward catches strays.
    const plans = await rewrite(false)
    const closing = closesOld && !request.keepOld ? from : null
    if (closing) {
      retiring.add(closing)
    }
    written()
    await deps.leadBatch?.ready
    // Why: what the old Lead had not read yet came from the chats that moved — the whole team.
    const held =
      whole &&
      from?.address &&
      deps.leadBatch?.accepts(
        from.address,
        (item) =>
          (deps.pulse.deliverySession
            ? deps.pulse.deliverySession(item.sessionId)
            : item.sessionId) === from.sessionId
      )
        ? deps.leadBatch.take(from.address)
        : null
    const by = scope.sessionId ? keyOf(scope.sessionId) : 'the owner'
    const notices = hqReassignNotices({ from, to, moved, by, plans, whole, held })

    const toldNewLead =
      to && notices.lead !== null
        ? await deps.deliver(to.sessionId, notices.lead).catch(() => false)
        : false
    if (held) {
      if (toldNewLead) {
        deps.leadBatch?.delivered(held)
      } else {
        deps.leadBatch?.restore(held)
      }
    }

    const rows = hqReassignRows({
      from,
      to,
      moved,
      notices,
      sessionOf: (sessionId) => deps.pulse.getSession(sessionId),
      at
    })
    if (rows.length > 0) {
      deps.pulse.record(rows)
    }
    if (closing && oldLead && deps.closeOldLead) {
      const { closeChat } = deps.closeOldLead
      const closed = await closeHqOldLeadTab(
        {
          ...deps.closeOldLead,
          live: deps.live,
          now: deps.now,
          retired: () => retiring.has(closing),
          // Why in the queue: a move giving the team back must not run while the tab closes.
          closeChat: (...chat) =>
            inTurn(async () => retiring.has(closing) && (await closeChat(...chat)))
        },
        oldLead
      )
      oldLeadTab = closed.tab
      oldLeadWaiting = closed.waiting
      lastOldLeadClose = closed.done.finally(() => retiring.delete(closing))
    }
    return result({
      plans,
      heldHandedOver: held && toldNewLead ? held.prompts.length : 0,
      toldNewLead
    })
  }

  return {
    reassign: (caller, request) => inTurn((written) => move(caller, request, written))
  }
}

let provided: HqLeadReassign | null = null

export function provideHqLeadReassign(service: HqLeadReassign | null): void {
  provided = service
}

export function getHqLeadReassign(): HqLeadReassign | null {
  return provided
}
