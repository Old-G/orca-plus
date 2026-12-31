// Custom build (FX2): the open chats a Lead's plans give it. A chat launched by someone else hangs under no
// Lead in HQ+, so only the plan says that it still works for this one.
import { hqPlanDoneIds, hqPlanRowDone } from '../../shared/hq-plan-rows'
import { hqPlanTaskRows } from '../../shared/hq-plan-tasks'
import type { HqLiveSession } from '../../shared/hq-sessions'
import { hqChatRefs } from '../../shared/hq-work-plan'
import { hqRewriteLeadLines, type HqPlanLead } from './hq-lead-plan-line'
import { hqReassignIsOpen } from './hq-lead-reassign-quiet'

const SHORT_ID = 8

export type HqPlanTexts = readonly { file: string; text: string }[]

export type HqPlanChatSources = {
  /** Every plan in HQ/runs; throws when one was not read. */
  plans: () => Promise<HqPlanTexts>
  /** Which chat took which plan row (`plan` is the file name without `.md`). */
  locks: () => readonly { plan: string; row: string; sessionId: string }[]
}

const words = (cell: string): Set<string> => new Set(cell.split(/[^\p{L}\p{N}_./-]+/u))

/** The open chats that a plan naming `lead` as its Lead now still holds: one on an unfinished row, or one that
 *  took a row the plan does not say is done. */
export function hqOpenChatsOnPlansOf(
  sources: { plans: HqPlanTexts; locks: HqPlanChatSources['locks'] },
  lead: HqPlanLead,
  live: Iterable<HqLiveSession>,
  chats: {
    /** The chat that goes on for a session id or a thread address. */
    newestOf: (ref: string) => string
    sessionsOn: (address: string) => readonly string[]
  }
): HqLiveSession[] {
  const named: HqPlanLead = {
    address: lead.address,
    sessionIds: lead.sessionIds.flatMap((id) => [id, id.slice(0, SHORT_ID)])
  }
  // Why the rewrite's own rule: the plans a whole move would take over are the ones to look at.
  const led = sources.plans.filter(
    ({ text }) => hqRewriteLeadLines(text, named, { address: null, sessionId: '' }, 0) !== null
  )
  if (led.length === 0) {
    return []
  }
  const locks = sources.locks()
  const onRow = new Set<string>()
  const cells: Set<string>[] = []
  for (const { file, text } of led) {
    const plan = file.replace(/\.md$/, '')
    // Why the sweep's rule (hq-done-rows): a row the plan does not list still holds its chat.
    const done = hqPlanDoneIds(text)
    for (const lock of locks) {
      if (lock.plan === plan && !done.has(lock.row)) {
        onRow.add(chats.newestOf(lock.sessionId))
      }
    }
    // Why every row: an id done in one table can still be open in another.
    for (const row of hqPlanTaskRows(text)) {
      if (hqPlanRowDone(row.status)) {
        continue
      }
      const { sessionRefs, addresses } = hqChatRefs(row.chat)
      for (const ref of [...sessionRefs, ...addresses]) {
        onRow.add(chats.newestOf(ref))
      }
      cells.push(words(row.chat))
    }
  }
  return [...live].filter((chat) => {
    if (!hqReassignIsOpen(chat)) {
      return false
    }
    const { sessionId, address } = chat
    const ids = [sessionId, ...(address ? chats.sessionsOn(address) : [])]
    const names = [
      ...ids.flatMap((id) => [id, id.slice(0, SHORT_ID)]),
      // Why: plans also name a chat by its thread's last part, without the project.
      ...(address ? [address, address.slice(address.indexOf('/') + 1)] : [])
    ]
    return onRow.has(sessionId) || cells.some((cell) => names.some((name) => cell.has(name)))
  })
}
