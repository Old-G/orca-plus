// Custom build (P2, P9): what the owner's Progress screen is drawn from — the last stage of every task,
// the plans whose rows they are, and the chats he opened himself.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import type { HqProgressFacts, HqProgressSince } from '../../shared/hq-progress'
import { hqProgressSuccessor } from '../../shared/hq-progress-screen'
import { getHqSessions } from '../hq-sessions/hq-sessions'
import { OwnerOpenedChats } from '../hq-sessions/hq-owner-opened'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

const ownerOpened = new OwnerOpenedChats()

export async function readHqProgressFacts(runtime: OrcaRuntimeService): Promise<HqProgressFacts> {
  const stages = runtime.pulseWorkStages()
  const his = await ownerOpened.of(stages.chatStarts(), runtime.pulseChatEvents())
  const records = runtime.parts.host.openedAgentSessionRecordStore()
  const works = stages.works()
  const nameOf = (id: string): string | null =>
    records?.getRecord(id)?.conversationName?.trim() || null
  // Why: `works` is one table for every HQ the app has had; the screen is about the one set now.
  const hq = runtime.parts.host.requireStore().getSettings().hqPath
  const runs = hq ? join(hq, 'runs') : null
  const here = works.filter(({ planPath }) => runs !== null && isPathInsideOrEqual(runs, planPath))
  const shown = new Set(here.map(({ key }) => key))
  const elsewhere = new Set(works.flatMap(({ key }) => (shown.has(key) ? [] : [key])))
  return {
    tasks: stages.states().filter(({ work }) => !elsewhere.has(work)),
    works: here,
    // Why all the plans: a chat of another HQ's plan is still not a chat without a plan.
    chats: stages.ownChats(his, works, nameOf)
  }
}

export async function readHqProgressSince(
  runtime: OrcaRuntimeService,
  { known, chats }: { known: readonly string[]; chats: readonly string[] }
): Promise<HqProgressSince> {
  const { works, ...facts } = await readHqProgressFacts(runtime)
  const held = new Set(known)
  return {
    ...facts,
    continues: runtime.pulseWorkStages().handoffsBehind(chats),
    plans: works.map((work) => {
      const stamp = createHash('sha256')
        .update(JSON.stringify(work))
        .digest('base64url')
        .slice(0, 16)
      return held.has(stamp) ? { stamp } : { stamp, work }
    })
  }
}

/** The chat this one's work went on in, by the Mac screen's own rule; null when it did not go anywhere. */
export async function readHqProgressNext(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<{ sessionId: string; name: string | null } | null> {
  // Why without `run`: that lists the chats, as the Mac's window does, and touches none.
  const listed = await getHqSessions()
    ?.sweep({})
    .catch(() => null)
  const sessions = new Map((listed?.sessions ?? []).map((one) => [one.sessionId, one]))
  const { continues } = runtime.pulseChats().list(undefined, undefined, true)
  const next = hqProgressSuccessor(sessionId, sessions, continues)
  return next === null ? null : { sessionId: next, name: sessions.get(next)?.name ?? null }
}
