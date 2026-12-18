import { createHash } from 'node:crypto'
import { hqIntakeKey, type HqIntake } from '../../shared/hq-slack-intake'
import { hqIsExternalChannel } from '../../shared/hq-intake-external'
import { hqAiWorthPrompt, parseHqAiWorth } from './hq-ai-marks-worth'
import type { HqExternalCardDeps } from './hq-external-card'

const WHERE = { clickup: 'ClickUp comments', gmail: 'emails', gitlab: 'GitLab comments' } as const

export type CheckFailure = 'invalid' | 'unavailable'
type WorkCheck = boolean | { reason: CheckFailure; attempts: number }
const checks = new WeakMap<
  HqExternalCardDeps['ask'] | (() => boolean),
  Map<string, Promise<WorkCheck>>
>()

export function checkKey(intake: HqIntake, question: string | null, parent?: string) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        hqIntakeKey(intake),
        intake.permalink,
        intake.sourceAccount,
        intake.text,
        intake.source,
        question,
        parent
      ])
    )
    .digest('hex')
}

export function isWork(
  deps: HqExternalCardDeps,
  intake: HqIntake,
  question: string | null,
  parent?: string,
  current?: () => boolean
) {
  const reader = current ?? deps.ask
  const pending = checks.get(reader) ?? new Map<string, Promise<WorkCheck>>()
  checks.set(reader, pending)
  const key = checkKey(intake, question, parent)
  const existing = pending.get(key)
  if (existing) {
    return existing
  }
  const check = classify(deps, intake, key, question, parent, current).finally(() =>
    pending.delete(key)
  )
  pending.set(key, check)
  return check
}

/** Count a shared check once, even if two readers are waiting for it. */
async function classify(
  deps: HqExternalCardDeps,
  intake: HqIntake,
  key: string,
  question: string | null,
  parent?: string,
  current?: () => boolean
): Promise<WorkCheck> {
  if (!intake.text.trim()) {
    return false
  }
  const where = hqIsExternalChannel(intake.channel) ? WHERE[intake.channel] : 'messages'
  const context = [intake.source, parent].filter(Boolean).join('\n')
  const output = await deps
    .ask(hqAiWorthPrompt(question, [intake.text], where, context))
    .catch(() => null)
  if (current?.() === false) {
    return { reason: 'unavailable', attempts: 0 }
  }
  const index = output === null ? undefined : parseHqAiWorth(output, 1)
  if (index === undefined) {
    const reason = output === null ? 'unavailable' : 'invalid'
    const attempts = deps.noteCheck(intake.channel, key, reason)
    deps.warn?.(`[hq-external-card] ${intake.channel} work check ${reason} (attempt ${attempts})`)
    return { reason, attempts }
  }
  deps.noteCheck(intake.channel, key, null)
  return index === 0
}
