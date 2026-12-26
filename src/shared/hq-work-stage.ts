// Custom build (hq-work-stages, P2): the stage a chat or a Lead records for a task —
// `orca hq task-event stage <stage>`. HQ+ shows the last one written; it never guesses a stage.

export const HQ_WORK_AGENT_STAGES = ['plan', 'doing', 'checking', 'works'] as const
export type HqWorkAgentStage = (typeof HQ_WORK_AGENT_STAGES)[number]
/** `accepted` is the owner's alone. */
export type HqWorkStage = HqWorkAgentStage | 'accepted'

/** A plan row, or a chat without a plan (`work` = `chat:<first session>`, `task` empty). */
export type HqWorkStageTask = { work: string; task: string }

export type HqWorkStageDetails = {
  /** What proves `works`: a link or a checked result. */
  evidence: string | null
  /** «Not finished»: what is left. */
  partial: string | null
  /** A page in HQ (path from its root) or an https link. */
  report: string | null
  /** The owner's message that asked for it: `<sessionId>` or `<sessionId>#<message id>`. */
  ask: string | null
  note: string | null
}

export type HqWorkStageRecord = HqWorkStageTask &
  HqWorkStageDetails & {
    id: number
    stage: HqWorkStage
    by: 'agent' | 'owner'
    /** The chat that wrote it; null for the owner's press outside a chat. */
    sessionId: string | null
    at: number
  }

export type HqWorkStageState = HqWorkStageTask & {
  /** The last record written, whatever its clock says. */
  current: HqWorkStageRecord
  /** The last record of each stage, oldest first; after a step back it still holds the later ones. */
  stages: HqWorkStageRecord[]
  /** The last ones named by any record of the task. */
  report: string | null
  ask: string | null
  /** The records that named them, maybe older than `stages`; absent from a host before P9. */
  reportId?: number | null
  askId?: number | null
}

export type HqWorkStageResult = {
  event: 'stage'
  ok: true
  /** `duplicate`: the task's last record already says exactly this. */
  status: 'written' | 'duplicate'
  record: HqWorkStageRecord
}

export type HqWorkStageInput = {
  stage?: string
  evidence?: string
  partial?: string
  report?: string
  ask?: string
  note?: string
}

const STAGE_WORDS: Record<string, HqWorkStage> = {
  plan: 'plan',
  план: 'plan',
  doing: 'doing',
  делаем: 'doing',
  checking: 'checking',
  проверяем: 'checking',
  works: 'works',
  работает: 'works',
  accepted: 'accepted',
  принял: 'accepted',
  принято: 'accepted',
  'ты принял': 'accepted'
}

const MAX_TEXT = 500
// Why: «ok» or «done» proves nothing; the shortest useful proof is a link or a short sentence.
const MIN_EVIDENCE = 10
const SESSION = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const ASK = new RegExp(`^${SESSION}(#\\S{1,200})?$`, 'i')

function detail(name: string, value: string | undefined): string | null {
  if (value === undefined) {
    return null
  }
  const clean = value.replace(/\s+/g, ' ').trim()
  if (!clean) {
    throw new Error(`Not written: --${name} is empty.`)
  }
  if (clean.length > MAX_TEXT) {
    throw new Error(
      `Not written: --${name} is ${clean.length} characters long, keep it to ${MAX_TEXT}.`
    )
  }
  return clean
}

/** What an agent may record; throws the reason it may not. */
export function readHqWorkStageInput(
  input: HqWorkStageInput
): HqWorkStageDetails & { stage: HqWorkAgentStage } {
  const word = (input.stage ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
  const stage = Object.hasOwn(STAGE_WORDS, word) ? STAGE_WORDS[word] : undefined
  if (!stage) {
    throw new Error(
      `Not written: a stage is one of ${HQ_WORK_AGENT_STAGES.join(', ')} (план, делаем, проверяем, работает), got "${input.stage ?? ''}".`
    )
  }
  if (stage === 'accepted') {
    throw new Error(
      'Not written: only the owner accepts a task («Ты принял»), a chat cannot do it for him. When the work is live and checked, record: stage works --evidence "<link or what you saw>".'
    )
  }
  const partial = detail('partial', input.partial)
  const evidence = detail('evidence', input.evidence)
  if (stage === 'works' && (evidence === null || evidence.length < MIN_EVIDENCE)) {
    throw new Error(
      'Not written: «работает» needs --evidence: a link, or what you checked on the live system and what you saw. Merged but not live yet is «checking».'
    )
  }
  const ask = detail('ask', input.ask)
  if (ask !== null && !ASK.test(ask)) {
    throw new Error(
      'Not written: --ask takes the chat session id of the owner’s message, or <session id>#<message id>.'
    )
  }
  return {
    stage,
    evidence,
    partial,
    report: detail('report', input.report),
    ask,
    note: detail('note', input.note)
  }
}
