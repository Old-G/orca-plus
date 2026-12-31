// Custom build (hq-lead-batch, owner 14.11; C9 30.11): messages from other chats to a chat launched
// with the role `lead` are held and handed over as one message — every turn re-reads the Lead's
// whole context, and the native chat's queue gives each queued message a turn of its own. A held
// batch goes a few seconds after its first message when the Lead is free, or as soon as the Lead's
// turn ends (what arrives meanwhile joins it); a message whose first line is NEEDS DECISION or
// BLOCKED goes at once. C9: the batch used to wait a fixed 10 minutes and then for the turn's end,
// so a DONE reached the Lead up to 20 minutes late, after the Lead had already moved on.
// LB1 (owner 31.12): a batch no chat takes goes back to its senders. The owner gets a card only when a
// receipt cannot be read, as sending anything then could repeat what a chat already has.
import { reportUrgency } from '../../shared/hq-report-urgency'
import { sendersOf, type HqLeadHeld, type HqLeadReturnReason } from './hq-lead-held'

export { parseHqLeadHeld, type HqLeadHeld } from './hq-lead-held'

/** In userData: the held messages, so a restart of Orca+ does not lose them. */
export const HQ_LEAD_BATCH_FILE = 'hq-lead-batch.json'
/** A batch waits this long for a free Lead before going anyway; also the wait between failed tries. */
export const HQ_LEAD_BATCH_WINDOW_MS = 10 * 60_000
/** Why: reports sent within seconds of each other (a worker's DONE right after its CLI note) join. */
export const HQ_LEAD_BATCH_SETTLE_MS = 5_000
/** How often a batch whose Lead is in a turn checks again whether the turn ended. */
export const HQ_LEAD_BATCH_BUSY_STEP_MS = 5_000
/** Why: after a restart the chat host and its records come up a little after the main process. */
export const HQ_LEAD_BATCH_START_DELAY_MS = 30_000
/** Why: a Lead that took nothing for this many windows is gone; its messages go back to their senders. */
export const HQ_LEAD_BATCH_MAX_TRIES = 3
/** How many times a restored batch whose receipt cannot be read is checked before the owner gets it. */
export const HQ_LEAD_BATCH_MAX_CHECKS = 20
/** Why a cap: a status stuck on «working» must not keep messages where nobody sees them. */
export const HQ_LEAD_BATCH_MAX_WAIT_MS = 24 * 60 * 60_000

/**
 * What came of one try: taken; not taken; `wait` — an open Lead in a turn, no failed try; `folder-gone` —
 * the Lead can never start again (T38); `unverified` — the receipt cannot be read, so it may be taken;
 * several batches — its messages are for different chats now, and each goes on its own.
 */
export type HqLeadFlush = boolean | 'wait' | 'folder-gone' | 'unverified' | HqLeadHeld[]

export type HqLeadGivenBack = {
  /** Its senders surely did not take these; they may still go to a Lead or be offered again. */
  refused: HqLeadHeld | null
  /** These may be with their senders already, or are there without a journal row. */
  unsettled: HqLeadHeld | null
}

/** A report the Lead must see at once: its first line starts with NEEDS DECISION or BLOCKED. */
export function hqLeadUrgent(text: string): boolean {
  return reportUrgency(text) !== null
}

function clock(at: number): string {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** One message for many: a single held message goes as it is. */
export function hqLeadBatchPrompt(prompts: string[], since: number): string {
  if (prompts.length === 1) {
    return prompts[0]
  }
  return [
    `Orca+ · ${prompts.length} messages to this Lead, held since ${clock(since)} and handed over in one turn:`,
    ...prompts
  ].join('\n\n')
}

export type HqLeadBatchDeps = {
  windowMs?: number
  settleMs?: number
  /** True while the chat on the batch's thread is in a turn or waits on a prompt. */
  busy: (held: HqLeadHeld) => boolean
  /** The HQ+ journal is switched off: everything waits, nothing counts as a try. */
  paused?: () => boolean
  /** Delivers the joined prompt to the open chat that has the Lead's work. */
  flush: (held: HqLeadHeld, prompt: string) => Promise<HqLeadFlush>
  /** Hands the messages back to their senders; with `last`, one that refuses again keeps only a journal row. */
  giveBack: (held: HqLeadHeld, why: HqLeadReturnReason, last: boolean) => Promise<HqLeadGivenBack>
  /** Custom build (T38): the chat's folder was removed from Orca, so nothing may be held for it. */
  folderGone?: (sessionId: string) => boolean
  /** Whether a chat has these messages cannot be told: the owner looks, the batch goes. */
  giveUp: (held: HqLeadHeld, prompt: string) => void
  load: () => Promise<HqLeadHeld[]>
  /**
   * Whether a batch saved before a restart already reached the Lead (its delivery receipt exists);
   * null when that cannot be told yet (the chat host is not up, the receipt is unreadable).
   * Why: an in-flight batch and a newer held one for the same Lead are both on disk; merged on
   * start they would get a new receipt id and resend what was already admitted. So a batch is
   * merged only once its receipt is known to be absent; until then it stays apart, unsent.
   */
  admitted?: (held: HqLeadHeld) => Promise<boolean | null>
  /** Writes the whole list; writes run one after another, the last one wins. */
  save: (held: HqLeadHeld[]) => Promise<void>
  now: () => number
  /** Runs `run` after `ms`; returns what cancels it. */
  schedule: (run: () => void, ms: number) => () => void
  log: (message: string) => void
}

export type HqLeadBatch = {
  /** Settles once the batches saved before a restart are back; hold and take wait for it. */
  ready: Promise<void>
  accepts: (address: string, eligible: (held: HqLeadHeld) => boolean) => boolean
  /** Holds one message for the Lead's thread; returns when its batch goes at the latest. */
  hold: (
    address: string,
    sessionId: string,
    prompt: string,
    sender?: string | null
  ) => { dueAt: number }
  folderGone: (sessionId: string) => boolean
  /**
   * Takes the thread's held messages out to go now with an urgent one; null when none. They stay
   * in the saved file until `delivered` or `restore`, so a restart mid-delivery keeps them.
   */
  take: (address: string) => HqLeadHeld | null
  /** The taken messages reached the Lead: they leave the saved file. */
  delivered: (held: HqLeadHeld) => void
  /** Custom build (T15): every batch not delivered yet; null when the saved ones were not read. */
  undelivered: () => HqLeadHeld[] | null
  /** Puts taken messages back in front of newer ones when their delivery failed. */
  restore: (held: HqLeadHeld) => void
  /** Picks up the batches saved before a restart; call once, right after creating — `ready` waits for it. */
  start: () => Promise<void>
}

export function createHqLeadBatch(deps: HqLeadBatchDeps): HqLeadBatch {
  const windowMs = deps.windowMs ?? HQ_LEAD_BATCH_WINDOW_MS
  const settleMs = deps.settleMs ?? HQ_LEAD_BATCH_SETTLE_MS
  const held = new Map<string, HqLeadHeld>()
  // A restart during admission must still find every unconfirmed batch.
  const inFlight = new Set<HqLeadHeld>()
  // Restored batches whose receipt could not be read yet: kept apart and on disk, never merged.
  let unverified: HqLeadHeld[] = []
  const checks = new WeakMap<HqLeadHeld, number>()
  let recheck: (() => void) | null = null
  // On their way back to their senders, apart from what is still for the Lead.
  const returning = new Set<HqLeadHeld>()
  let read = false
  const timers = new Map<string, () => void>()
  let started: (() => void) | null = null
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })

  let writes: Promise<unknown> = Promise.resolve()
  /** False when the file was not written. */
  const save = (): Promise<boolean> => {
    const snapshot = structuredClone([...held.values(), ...inFlight, ...unverified, ...returning])
    const written = writes
      .then(() => deps.save(snapshot))
      .then(() => true)
      .catch((error: unknown) => {
        deps.log(`could not save held messages: ${String(error)}`)
        return false
      })
    writes = written
    return written
  }

  const arm = (address: string, ms: number): void => {
    timers.get(address)?.()
    timers.set(
      address,
      deps.schedule(() => void fire(address), Math.max(0, ms))
    )
  }

  const disarm = (address: string): void => {
    timers.get(address)?.()
    timers.delete(address)
  }

  /** Unreadable counts as free: the try itself then tells, and a failed one is tried again. */
  const busy = (batch: HqLeadHeld): boolean => {
    try {
      return deps.busy(batch)
    } catch (error) {
      deps.log(`state of the chat for ${batch.address} not read: ${String(error)}`)
      return false
    }
  }

  const fire = async (address: string): Promise<void> => {
    timers.delete(address)
    const batch = held.get(address)
    if (!batch) {
      return
    }
    if (deps.paused?.()) {
      arm(address, windowMs)
      return
    }
    // Why the cap: a status stuck on «working» must not keep a report forever; past it the
    // message goes into the chat's own queue, which hands it over when the turn ends.
    if (busy(batch) && deps.now() < batch.since + windowMs) {
      arm(address, HQ_LEAD_BATCH_BUSY_STEP_MS)
      return
    }
    held.delete(address)
    inFlight.add(batch)
    await go(batch)
  }

  const go = async (batch: HqLeadHeld): Promise<void> => {
    const { address } = batch
    let result: HqLeadFlush = false
    try {
      result = await deps.flush(batch, hqLeadBatchPrompt(batch.prompts, batch.since))
    } catch (error) {
      deps.log(`batch for ${address} failed: ${String(error)}`)
    }
    if (result === true) {
      inFlight.delete(batch)
      save()
      return
    }
    if (Array.isArray(result)) {
      inFlight.delete(batch)
      for (const part of result) {
        inFlight.add(part)
      }
      // Why before any part goes: after a crash each is known by its own receipt, not by the whole one's.
      if (!(await save())) {
        for (const part of result) {
          inFlight.delete(part)
        }
        restore({ ...batch, dueAt: deps.now() + windowMs }, batch)
        return
      }
      await Promise.all(result.map(go))
      return
    }
    const dueAt = deps.now() + windowMs
    if (result === 'wait' && deps.now() < batch.since + HQ_LEAD_BATCH_MAX_WAIT_MS) {
      restore({ ...batch, dueAt }, batch)
      return
    }
    const tried = { ...batch, tries: batch.tries + 1, dueAt }
    if (result === 'unverified') {
      inFlight.delete(batch)
      unverified.push(tried)
      save()
      armRecheck()
      return
    }
    if (result !== 'folder-gone' && tried.tries < HQ_LEAD_BATCH_MAX_TRIES) {
      deps.log(`batch for ${address} not taken; tries again in ${windowMs / 60_000} min`)
      restore(tried, batch)
      return
    }
    deps.log(`batch for ${address} has no chat to take it (${String(result)}); it goes back`)
    inFlight.delete(batch)
    const back: HqLeadHeld = {
      ...tried,
      returning: result === 'folder-gone' ? 'folder-gone' : 'not-taken'
    }
    returning.add(back)
    // Why before any sender is told: a restart must not hand a Lead what its sender has back.
    if (!(await save()) || deps.paused?.()) {
      returning.delete(back)
      restore({ ...batch, dueAt }, batch)
      return
    }
    await sendBack(back, true)
  }

  /** With `mayRetryLead`, what the senders surely refused waits for a Lead again. */
  const sendBack = async (batch: HqLeadHeld, mayRetryLead = false): Promise<void> => {
    const last = batch.tries >= HQ_LEAD_BATCH_MAX_TRIES * 2
    const { refused, unsettled } = await deps
      .giveBack(batch, batch.returning ?? 'not-taken', last)
      .catch((error: unknown): HqLeadGivenBack => {
        deps.log(`batch for ${batch.address} could not go back: ${String(error)}`)
        return { refused: null, unsettled: batch }
      })
    returning.delete(batch)
    if (unsettled && (deps.paused?.() || !(last && askOwner(unsettled)))) {
      keepReturning(unsettled)
    }
    if (refused && mayRetryLead) {
      const { returning: _, ...again } = refused
      restore(again)
      return
    }
    if (refused) {
      keepReturning(refused)
    }
    save()
  }

  const keepReturning = (batch: HqLeadHeld): void => {
    returning.add(batch)
    deps.schedule(
      () => {
        returning.delete(batch)
        if (deps.paused?.()) {
          keepReturning({ ...batch, dueAt: deps.now() + windowMs })
          return
        }
        const next = { ...batch, tries: batch.tries + 1, dueAt: deps.now() + windowMs }
        returning.add(next)
        void sendBack(next)
      },
      Math.max(0, batch.dueAt - deps.now())
    )
  }

  /** False when the card could not be written: the batch is then the only copy and stays. */
  const askOwner = (batch: HqLeadHeld): boolean => {
    try {
      deps.giveUp(batch, hqLeadBatchPrompt(batch.prompts, batch.since))
      deps.log(`receipt for ${batch.address} unreadable; batch handed to the owner`)
      return true
    } catch (error) {
      deps.log(`batch for ${batch.address} could not reach the owner: ${String(error)}`)
      return false
    }
  }

  const armRecheck = (): void => {
    recheck ??= deps.schedule(() => {
      recheck = null
      void recover()
    }, HQ_LEAD_BATCH_START_DELAY_MS)
  }

  /** Back among the held ones; the caller saves. */
  const putBack = (batch: HqLeadHeld): void => {
    const later = held.get(batch.address)
    const merged: HqLeadHeld = later
      ? {
          // Why its own sessionId stays: the chat first written to can outlive the one after it.
          ...batch,
          part: undefined,
          prompts: [...batch.prompts, ...later.prompts],
          senders: [...sendersOf(batch), ...sendersOf(later)],
          since: Math.min(batch.since, later.since),
          dueAt: Math.min(batch.dueAt, later.dueAt),
          // Why: messages held after a failed try get the full count of tries of their own.
          tries: Math.min(batch.tries, later.tries)
        }
      : batch
    held.set(batch.address, merged)
    arm(batch.address, merged.dueAt - deps.now())
  }

  const restore = (batch: HqLeadHeld, sent: HqLeadHeld = batch): void => {
    inFlight.delete(sent)
    putBack(batch)
    save()
  }

  // Why one write after all are back: a write in between would drop the rest if Orca+ crashed then.
  const recover = async (): Promise<void> => {
    if (deps.paused?.()) {
      armRecheck()
      return
    }
    const pending = [...unverified]
    const keep: HqLeadHeld[] = []
    const unknown: HqLeadHeld[] = []
    let dropped = false
    for (const batch of pending) {
      const done = await (deps.admitted?.(batch) ?? Promise.resolve(false)).catch(
        (error: unknown) => {
          deps.log(`could not check the receipt for ${batch.address}: ${String(error)}`)
          return null
        }
      )
      if (done === true) {
        deps.log(`batch for ${batch.address} was delivered before the restart; dropped`)
        dropped = true
      } else if (done === false) {
        keep.push(batch)
      } else {
        unknown.push(batch)
      }
    }
    if (deps.paused?.()) {
      armRecheck()
      return
    }
    const waiting = unknown.filter((batch) => {
      const count = (checks.get(batch) ?? 0) + 1
      checks.set(batch, count)
      // Why the owner: resending under a new id may repeat what the Lead took, and the old id is
      // what cannot be verified; a person sees it once instead.
      if (count >= HQ_LEAD_BATCH_MAX_CHECKS && askOwner(batch)) {
        dropped = true
        return false
      }
      return true
    })
    // Batches that joined while the receipts were read stay for the next check.
    unverified = [...waiting, ...unverified.filter((batch) => !pending.includes(batch))]
    const earliest = deps.now() + HQ_LEAD_BATCH_START_DELAY_MS
    for (const batch of keep) {
      putBack({ ...batch, dueAt: Math.max(batch.dueAt, earliest) })
    }
    if (keep.length > 0 || dropped) {
      save()
    }
    if (unverified.length > 0) {
      armRecheck()
    }
  }

  return {
    ready,
    accepts(address, eligible) {
      const queued = held.get(address)
      return (
        (!queued || eligible(queued)) &&
        [...inFlight, ...unverified, ...returning].every(
          (item) => item.address !== address || eligible(item)
        )
      )
    },
    folderGone: (sessionId) => deps.folderGone?.(sessionId) ?? false,
    hold(address, sessionId, prompt, sender = null) {
      const at = deps.now()
      const known = held.get(address)
      if (known) {
        known.senders = [...sendersOf(known), sender]
        known.prompts.push(prompt)
        save()
        return { dueAt: known.dueAt }
      }
      const batch: HqLeadHeld = {
        address,
        sessionId,
        prompts: [prompt],
        senders: [sender],
        since: at,
        dueAt: at + settleMs,
        tries: 0
      }
      held.set(address, batch)
      save()
      arm(address, settleMs)
      return { dueAt: batch.dueAt }
    },
    take(address) {
      const batch = held.get(address) ?? null
      if (batch) {
        held.delete(address)
        inFlight.add(batch)
        disarm(address)
      }
      return batch
    },
    delivered(batch) {
      if (inFlight.delete(batch)) {
        save()
      }
    },
    undelivered: () => (read ? [...held.values(), ...inFlight, ...unverified] : null),
    restore: (batch) => restore(batch),
    async start() {
      try {
        const saved = await deps.load().catch((error: unknown) => {
          deps.log(`could not read held messages: ${String(error)}`)
          return null
        })
        unverified = (saved ?? []).filter((batch) => !batch.returning)
        read = saved !== null
        const earliest = deps.now() + HQ_LEAD_BATCH_START_DELAY_MS
        for (const batch of (saved ?? []).filter((item) => item.returning)) {
          keepReturning({ ...batch, dueAt: Math.max(batch.dueAt, earliest) })
        }
        await recover()
      } finally {
        started?.()
      }
    }
  }
}
