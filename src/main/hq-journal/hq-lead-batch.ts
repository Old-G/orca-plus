// Custom build (hq-lead-batch, owner 14.11; C9 30.11): messages from other chats to a chat launched
// with the role `lead` are held and handed over as one message — every turn re-reads the Lead's
// whole context, and the native chat's queue gives each queued message a turn of its own. A held
// batch goes a few seconds after its first message when the Lead is free, or as soon as the Lead's
// turn ends (what arrives meanwhile joins it); a message whose first line is NEEDS DECISION or
// BLOCKED goes at once. C9: the batch used to wait a fixed 10 minutes and then for the turn's end,
// so a DONE reached the Lead up to 20 minutes late, after the Lead had already moved on.
import { reportUrgency } from '../../shared/hq-report-urgency'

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
/** Why: a Lead that took nothing for this many windows is gone; the owner is told instead. */
export const HQ_LEAD_BATCH_MAX_TRIES = 3
/** How many times a restored batch whose receipt cannot be read is checked before the owner gets it. */
export const HQ_LEAD_BATCH_MAX_CHECKS = 20

/** A report the Lead must see at once: its first line starts with NEEDS DECISION or BLOCKED. */
export function hqLeadUrgent(text: string): boolean {
  return reportUrgency(text) !== null
}

export type HqLeadHeld = {
  /** The Lead's thread, the batch's key: a handoff's new chat takes it over, and the batch with it. */
  address: string
  /** The chat the first message was for; the batch goes there when no chat holds the thread. */
  sessionId: string
  /** Each message as it would have been delivered alone. */
  prompts: string[]
  since: number
  dueAt: number
  /** Deliveries that failed so far. */
  tries: number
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
  /** Delivers the joined prompt, bringing a closed chat back; false keeps the batch held. */
  flush: (held: HqLeadHeld, prompt: string) => Promise<boolean>
  /** The Lead took nothing for HQ_LEAD_BATCH_MAX_TRIES windows: tell the owner, the batch goes. */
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
  hold: (address: string, sessionId: string, prompt: string) => { dueAt: number }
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

export function parseHqLeadHeld(text: string): HqLeadHeld[] {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return []
  }
  if (!Array.isArray(value)) {
    return []
  }
  return value
    .filter(
      (item): item is HqLeadHeld =>
        typeof item === 'object' &&
        item !== null &&
        typeof item.sessionId === 'string' &&
        typeof item.address === 'string' &&
        Array.isArray(item.prompts) &&
        item.prompts.length > 0 &&
        item.prompts.every((prompt: unknown) => typeof prompt === 'string') &&
        typeof item.since === 'number' &&
        typeof item.dueAt === 'number'
    )
    .map((item) => ({ ...item, tries: typeof item.tries === 'number' ? item.tries : 0 }))
}

export function createHqLeadBatch(deps: HqLeadBatchDeps): HqLeadBatch {
  const windowMs = deps.windowMs ?? HQ_LEAD_BATCH_WINDOW_MS
  const settleMs = deps.settleMs ?? HQ_LEAD_BATCH_SETTLE_MS
  const held = new Map<string, HqLeadHeld>()
  // A restart during admission must still find every unconfirmed batch.
  const inFlight = new Set<HqLeadHeld>()
  // Restored batches whose receipt could not be read yet: kept apart and on disk, never merged.
  let unverified: HqLeadHeld[] = []
  let checks = 0
  let read = false
  const timers = new Map<string, () => void>()
  let started: (() => void) | null = null
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })

  let writes = Promise.resolve()
  const save = (): void => {
    const snapshot = structuredClone([...held.values(), ...inFlight, ...unverified])
    writes = writes
      .then(() => deps.save(snapshot))
      .catch((error: unknown) => deps.log(`could not save held messages: ${String(error)}`))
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

  const fire = async (address: string): Promise<void> => {
    timers.delete(address)
    const batch = held.get(address)
    if (!batch) {
      return
    }
    // Why the cap: a status stuck on «working» must not keep a report forever; past it the
    // message goes into the chat's own queue, which hands it over when the turn ends.
    if (deps.busy(batch) && deps.now() < batch.since + windowMs) {
      arm(address, HQ_LEAD_BATCH_BUSY_STEP_MS)
      return
    }
    held.delete(address)
    inFlight.add(batch)
    const prompt = hqLeadBatchPrompt(batch.prompts, batch.since)
    const delivered = await deps.flush(batch, prompt).catch((error: unknown) => {
      deps.log(`batch for ${address} failed: ${String(error)}`)
      return false
    })
    inFlight.delete(batch)
    if (delivered) {
      save()
      return
    }
    const tries = batch.tries + 1
    if (tries >= HQ_LEAD_BATCH_MAX_TRIES) {
      try {
        deps.giveUp({ ...batch, tries }, prompt)
        deps.log(`batch for ${address} not taken ${tries} times; handed to the owner`)
        save()
        return
      } catch (error) {
        // Why: the batch is the only copy of the joined messages; it stays until someone sees it.
        deps.log(`batch for ${address} could not reach the owner: ${String(error)}`)
      }
    }
    deps.log(`batch for ${address} not taken; tries again in ${windowMs / 60_000} min`)
    restore({ ...batch, tries, dueAt: deps.now() + windowMs })
  }

  const restore = (batch: HqLeadHeld): void => {
    inFlight.delete(batch)
    const later = held.get(batch.address)
    const merged: HqLeadHeld = later
      ? {
          ...batch,
          sessionId: later.sessionId,
          prompts: [...batch.prompts, ...later.prompts],
          since: Math.min(batch.since, later.since),
          dueAt: Math.min(batch.dueAt, later.dueAt),
          // Why: messages held after a failed try get the full count of tries of their own.
          tries: Math.min(batch.tries, later.tries)
        }
      : batch
    held.set(batch.address, merged)
    save()
    arm(batch.address, merged.dueAt - deps.now())
  }

  // Why check all first: restore() writes the file; a write between lookups would drop the
  // batches not checked yet if Orca+ crashed meanwhile.
  const recover = async (): Promise<void> => {
    const pending = unverified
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
    checks += 1
    if (unknown.length > 0 && checks >= HQ_LEAD_BATCH_MAX_CHECKS) {
      for (const batch of unknown.splice(0)) {
        // Why the owner: resending under a new id may repeat what the Lead took, and the old id is
        // what cannot be verified; a person sees it once instead.
        try {
          deps.giveUp(batch, hqLeadBatchPrompt(batch.prompts, batch.since))
          deps.log(`receipt for ${batch.address} unreadable; batch handed to the owner`)
          dropped = true
        } catch (error) {
          deps.log(`batch for ${batch.address} could not reach the owner: ${String(error)}`)
          unknown.push(batch)
        }
      }
    }
    unverified = unknown
    const earliest = deps.now() + HQ_LEAD_BATCH_START_DELAY_MS
    for (const batch of keep) {
      restore({ ...batch, dueAt: Math.max(batch.dueAt, earliest) })
    }
    if (keep.length === 0 && dropped) {
      save()
    }
    if (unverified.length > 0) {
      deps.schedule(() => void recover(), HQ_LEAD_BATCH_START_DELAY_MS)
    }
  }

  return {
    ready,
    accepts(address, eligible) {
      const queued = held.get(address)
      return (
        (!queued || eligible(queued)) &&
        [...inFlight, ...unverified].every((item) => item.address !== address || eligible(item))
      )
    },
    hold(address, sessionId, prompt) {
      const at = deps.now()
      const known = held.get(address)
      if (known) {
        known.prompts.push(prompt)
        known.sessionId = sessionId
        save()
        return { dueAt: known.dueAt }
      }
      const batch: HqLeadHeld = {
        address,
        sessionId,
        prompts: [prompt],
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
    restore,
    async start() {
      try {
        const saved = await deps.load().catch((error: unknown) => {
          deps.log(`could not read held messages: ${String(error)}`)
          return null
        })
        unverified = saved ?? []
        read = saved !== null
        await recover()
      } finally {
        started?.()
      }
    }
  }
}
