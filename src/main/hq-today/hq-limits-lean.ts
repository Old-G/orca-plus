// Custom build (hq-limits-lean, 02.12): two background model runs that cost subscription limits for
// little. A chat name is already the first line of a lead's brief (W, LEAD, REVIEW headings), and a feed
// post is the first line of what the chat reported. Both are now taken from the text; the model stays
// for the rest. Non-ASCII is escaped: the orcad bundle must stay ASCII after minifying.
import type { ResolvedSourceControlAiGenerationParams } from '../../shared/source-control/ai/source-control-ai-operation-resolution'
import type { AgentGenerationFailureOutput } from '../text-generation/failures/agent-failure-output'
import type { HqFeedItem } from '../../shared/hq-feed'
import { markdownPlainLine } from '../../shared/markdown/markdown-plain-line'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { HQ_LEAN_ARGS, shouldRetryLeanRunInFull } from './hq-background-lean'

export const HQ_CHAT_HEADING_MAX = 60
export const HQ_CHAT_NAME_MODEL = 'haiku'
// «W · …»: the middle dot is \u00b7.
const HEADING = /^(?:W|LEAD|SUB-LEAD|REVIEW)\s\u00b7\s\S/u
// The brief's tail («… . \u041e\u0442 \u043b\u0438\u0434\u0430 (LEAD · …)»): after a full stop or as its own words.
const FROM_LEAD =
  /(?:\.\s*(?:\u041e\u0442 \u043b\u0438\u0434\u0430|From the lead|Lead:)|\s+(?:\u041e\u0442 \u043b\u0438\u0434\u0430|From the lead)(?=[\s(:]|$)).*$/u

/**
 * The chat's name when its first line is a heading a lead wrote (W, LEAD, SUB-LEAD or REVIEW, a dot,
 * at most 60 characters) once the «from the lead» tail of a worker brief is cut off. Null = not a
 * heading, ask the model.
 */
export function hqChatHeadingName(firstPrompt: string): string | null {
  const line = firstPrompt.split(/\r?\n/u).find((candidate) => candidate.trim().length > 0)
  const name = (line ?? '')
    .trim()
    .replace(FROM_LEAD, '')
    .replace(/[.:;,\s]+$/u, '')
    .trim()
  return HEADING.test(name) && name.length <= HQ_CHAT_HEADING_MAX ? name : null
}

/**
 * Naming of a Claude chat the owner gave no recipe or model for: Haiku, started lean. Anything the
 * owner set (a model, extra arguments, another agent) is left as it is.
 */
export function leanChatNameParams(
  params: ResolvedSourceControlAiGenerationParams
): ResolvedSourceControlAiGenerationParams {
  if (params.agentId !== 'claude' || !params.usesOrcaDefaultModel || params.agentArgs?.trim()) {
    return params
  }
  // Why: the effort inherited from the default model does not exist for Haiku.
  return { ...params, model: HQ_CHAT_NAME_MODEL, thinkingLevel: undefined, agentArgs: HQ_LEAN_ARGS }
}

/** A lean naming run the CLI refused for a flag is asked once more with the owner's own parameters. */
export function shouldRetryChatNameInFull(
  lean: ResolvedSourceControlAiGenerationParams,
  original: ResolvedSourceControlAiGenerationParams,
  failure: AgentGenerationFailureOutput | undefined
): boolean {
  return lean !== original && shouldRetryLeanRunInFull(failure)
}

const COMMIT_PREFIX =
  /^(?:feat|fix|chore|docs|refactor|test|tests|perf|style|build|ci|revert|custom)(?:\([^)]*\))?!?:\s+/iu

function firstLine(text: string | null | undefined): string {
  for (const line of (text ?? '').split(/\r?\n/u)) {
    // Rules and code fences carry no words.
    if (/^\s*(?:[-*_=]{3,}|`{3,}.*|~{3,}.*)\s*$/u.test(line)) {
      continue
    }
    const plain = markdownPlainLine(line).replace(/\s+/gu, ' ')
    if (plain) {
      return plain
    }
  }
  return ''
}

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${sliceAtCodeUnitLimit(text, max - 1).trimEnd()}\u2026`
}

/** A feed post from the event's own text, no model: the first line of the report, the commit's subject. */
export function hqMechanicalFeedPost(item: HqFeedItem, max: number): string {
  if (item.kind === 'session') {
    return cut(firstLine(item.body) || item.title, max)
  }
  if (item.kind === 'sent') {
    const arrow = item.title.indexOf(' \u2192 ')
    const service = arrow === -1 ? item.title : item.title.slice(0, arrow)
    const to = arrow === -1 ? '' : item.title.slice(arrow + 3)
    const where = to
      ? `\u041e\u0442\u043f\u0440\u0430\u0432\u043b\u0435\u043d\u043e ${to} (${service})`
      : '\u041e\u0442\u043f\u0440\u0430\u0432\u043b\u0435\u043d\u043e'
    const said = firstLine(item.body)
    return cut(said ? `${where}: ${said}` : where, max)
  }
  const subject = item.title.replace(COMMIT_PREFIX, '').trim() || item.title
  return cut(subject, max)
}
