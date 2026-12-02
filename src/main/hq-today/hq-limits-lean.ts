// Custom build (hq-limits-lean, 02.12): two background model runs that cost subscription limits for
// little. A chat name is already the first line of a lead's brief («W · T3 …»), and a feed post is the
// first line of what the chat reported. Both are now taken from the text; the model stays for the rest.
import type { ResolvedSourceControlAiGenerationParams } from '../../shared/source-control/ai/source-control-ai-operation-resolution'
import type { HqFeedItem } from '../../shared/hq-feed'
import { HQ_LEAN_ARGS } from './hq-background-lean'

export const HQ_CHAT_HEADING_MAX = 60
const HEADING = /^(?:W|LEAD|SUB-LEAD|REVIEW)\s·\s\S/u
export const HQ_CHAT_NAME_MODEL = 'haiku'

/**
 * The chat's name when its first line is a heading a lead wrote (`W ·`, `LEAD ·`, `SUB-LEAD ·`,
 * `REVIEW ·`, at most 60 characters). A worker's heading runs on into «. От лида (…)»; the part before
 * the first sentence end counts as the heading then. Null = not a heading, ask the model.
 */
export function hqChatHeadingName(firstPrompt: string): string | null {
  const line = firstPrompt.split(/\r?\n/u).find((candidate) => candidate.trim().length > 0)
  const first = line?.trim() ?? ''
  if (!HEADING.test(first)) {
    return null
  }
  const heading = first.length > HQ_CHAT_HEADING_MAX ? (first.split(/\.\s/u)[0] ?? '') : first
  const name = heading.replace(/[.:;,\s]+$/u, '').trim()
  return name.length > 0 && name.length <= HQ_CHAT_HEADING_MAX && HEADING.test(name) ? name : null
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
  return { ...params, model: HQ_CHAT_NAME_MODEL, agentArgs: HQ_LEAN_ARGS }
}

const COMMIT_PREFIX = /^[a-z]+(?:\([^)]*\))?!?:\s+/iu
const MARKUP_LEAD = /^[\s>#*_`\-•–—\d.)]+/u

function firstLine(text: string | null | undefined): string {
  const line = (text ?? '').split(/\r?\n/u).find((candidate) => candidate.replace(MARKUP_LEAD, '').trim())
  return (line ?? '').replace(MARKUP_LEAD, '').replace(/[*_`]+/gu, '').replace(/\s+/gu, ' ').trim()
}

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

/** A feed post from the event's own text, no model: the first line of the report, the commit's subject. */
export function hqMechanicalFeedPost(item: HqFeedItem, max: number): string {
  if (item.kind === 'session') {
    return cut(firstLine(item.body) || item.title, max)
  }
  if (item.kind === 'sent') {
    const [service, to] = item.title.split(' → ')
    const where = to ? `Отправлено ${to} (${service})` : 'Отправлено'
    const said = firstLine(item.body)
    return cut(said ? `${where}: ${said}` : where, max)
  }
  const subject = item.title.replace(COMMIT_PREFIX, '').trim() || item.title
  return cut(subject, max)
}
