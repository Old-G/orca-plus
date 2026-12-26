// Custom build (P2, P9): what the owner's Progress screen is drawn from — the last stage of every task,
// the plans whose rows they are, and the chats he opened himself.
import type { HqProgressFacts } from '../../shared/hq-progress'
import { OwnerOpenedChats } from '../hq-sessions/hq-owner-opened'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

const ownerOpened = new OwnerOpenedChats()

export async function readHqProgressFacts(runtime: OrcaRuntimeService): Promise<HqProgressFacts> {
  const stages = runtime.pulseWorkStages()
  const his = await ownerOpened.of(stages.chatStarts(), runtime.pulseChatEvents())
  const records = runtime.openedAgentSessionRecordStore()
  const works = stages.works()
  const nameOf = (id: string): string | null =>
    records?.getRecord(id)?.conversationName?.trim() || null
  return { tasks: stages.states(), works, chats: stages.ownChats(his, works, nameOf) }
}
