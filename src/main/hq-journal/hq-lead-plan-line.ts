// Custom build (hq-lead-reassign, owner 16.11): a Lead's plan file names its Lead in a line
// `Lead chat: <address> (<sessionId>) · started … · …` (`Sub-lead chat:` for a sub-lead). Workers read
// the Lead's address there before each report, and the lead-guard hook finds the Lead by it, so a lead
// change rewrites that line: the new Lead's address and session, the old one kept as «(was: …)».
import { readdirSync, statSync } from 'node:fs'
import { readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hqPlanHasOpenRow } from '../../shared/hq-plan-rows'

const LEAD_LINE = /^([\s*_>#-]*(?:sub-?lead|lead) chat:\s*)(.*)$/i
// Why: «(was: <old lead>)» (or its Russian word) names a Lead the plan had before; the hook skips it too.
const WAS =
  /\(\s*(?:\u0431\u044b\u043b[\u0430\u0438]?|was|\u043f\u0440\u0435\u0436\u043d\u0438\u0439|old)(?![\p{L}\p{N}_])[^)]*\)/giu
const SEPARATOR = ' · '

export type HqPlanLead = {
  /** The Lead's thread address and every session it had on it. */
  address: string | null
  sessionIds: readonly string[]
}

function names(head: string, lead: HqPlanLead): boolean {
  const bare = head.replace(WAS, ' ').replace(/`/g, ' ')
  const words = new Set(bare.split(/[\s(),;]+/).filter(Boolean))
  return (
    (lead.address !== null && words.has(lead.address)) ||
    lead.sessionIds.some((id) => words.has(id))
  )
}

function stamp(at: number): string {
  const date = new Date(at)
  return `${String(date.getDate()).padStart(2, '0')}.${String(date.getMonth() + 1).padStart(2, '0')}`
}

/** One plan's `Lead chat:` line: who leads it now, and who it names as the Lead before. */
export type HqPlanLeadRef = {
  file: string
  current: readonly string[]
  was: readonly string[]
  /** The plan's first lines: a launched successor's plan tells who the old Lead was. */
  text: string
  /** Custom build (T15): the whole plan has a row not DONE / CANCELLED; undefined: not looked at. */
  openRows?: boolean
}

function wordsOf(text: string): string[] {
  return text
    .replace(/`/g, ' ')
    .split(/[\s(),;]+/)
    .filter(Boolean)
}

/** Custom build (hq-lead-handover, T2): the Lead lines of a plan text (not `Sub-lead chat:`), each split
 *  into its current Lead's words (address, session id) and the «(was: …)» words. */
export function hqPlanLeadRefs(file: string, text: string): HqPlanLeadRef[] {
  const refs: HqPlanLeadRef[] = []
  for (const line of text.split('\n')) {
    const match = LEAD_LINE.exec(line)
    if (!match || /sub-?lead/i.test(match[1])) {
      continue
    }
    const cut = match[2].indexOf(SEPARATOR)
    const head = cut === -1 ? match[2] : match[2].slice(0, cut)
    const was = [...head.matchAll(WAS)].flatMap((found) =>
      wordsOf(found[0].replace(/^\(\s*\S+/, ''))
    )
    refs.push({ file, current: wordsOf(head.replace(WAS, ' ')), was, text })
  }
  return refs
}

/**
 * Custom build (router not-mine loop, owner 02.12): a chat that passed its plan on — a plan's `Lead chat:`
 * line keeps it only as «(was: …)» and no plan names it as the Lead now. Such a chat answers every message
 * with «не моё», so the router does not offer it (01.12: the old Lead got one message 34 times).
 */
export function hqPlanLeadPassedOn(
  refs: readonly HqPlanLeadRef[],
  chat: { sessionId: string; address: string | null }
): boolean {
  const tokens = new Set(
    [chat.sessionId, chat.sessionId.slice(0, 8), chat.address].filter(
      (token): token is string => !!token
    )
  )
  const named = (words: readonly string[]): boolean => words.some((word) => tokens.has(word))
  return refs.some((ref) => named(ref.was)) && !refs.some((ref) => named(ref.current))
}

// Why: the Lead line sits in the plan's first lines; the sweep reads this every two minutes.
const PLAN_HEAD_CHARS = 6_000

/** The full text of every plan in `<hq>/runs`, by file name. */
export async function hqReadPlanTexts(hqPath: string): Promise<Map<string, string>> {
  const runs = join(hqPath, 'runs')
  // Why throws: a plan not read could be the one that still names the old Lead; the sweep then decides nothing.
  // Custom build (hq-smart-close, Codex 07.12): an HQ folder without runs/ has no plans; a plan that fails to
  // read after the listing still throws.
  const names = await readdir(runs).catch(async (error: unknown) => {
    // Why (Codex 07.12): a missing HQ folder itself (a drive unplugged) is no «no plans» — stat throws then.
    if (
      (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' &&
      (await stat(hqPath)).isDirectory()
    ) {
      return [] as string[]
    }
    throw error
  })
  const texts = new Map<string, string>()
  for (const name of names.filter((entry) => entry.endsWith('.md')).sort()) {
    texts.set(name, await readFile(join(runs, name), 'utf8'))
  }
  return texts
}

/** Custom build (ship review 09.12 r3): the plan file names in `<hq>/runs`, synchronously, by hqReadPlanTexts'
 *  rule — an HQ folder without runs/ has no plans; a missing HQ folder itself throws. */
export function hqPlanNamesSync(hqPath: string): string[] {
  try {
    return readdirSync(join(hqPath, 'runs'))
      .filter((entry) => entry.endsWith('.md'))
      .sort()
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' &&
      statSync(hqPath).isDirectory()
    ) {
      return []
    }
    throw error
  }
}

/** The Lead lines of one plan file's text, from its head as the sweep reads it. */
export function hqPlanHeadLeadRefs(name: string, text: string): HqPlanLeadRef[] {
  return hqPlanLeadRefs(name, text.slice(0, PLAN_HEAD_CHARS))
}

/** The Lead lines of plan texts read by hqReadPlanTexts. */
export function hqPlanLeadRefsOf(texts: ReadonlyMap<string, string>): HqPlanLeadRef[] {
  return [...texts].flatMap(([name, text]) => {
    const refs = hqPlanHeadLeadRefs(name, text)
    const openRows = refs.length > 0 && hqPlanHasOpenRow(text)
    return refs.map((ref) => ({ ...ref, openRows }))
  })
}

/** The Lead lines of every plan in `<hq>/runs`. */
export async function hqReadPlanLeadRefs(hqPath: string): Promise<HqPlanLeadRef[]> {
  return hqPlanLeadRefsOf(await hqReadPlanTexts(hqPath))
}

/** The plan text with each Lead line naming `from` rewritten to `to`; null when none names it. */
export function hqRewriteLeadLines(
  text: string,
  from: HqPlanLead,
  to: { address: string | null; sessionId: string },
  at: number
): string | null {
  let changed = false
  const lines = text.split('\n').map((line) => {
    const match = LEAD_LINE.exec(line)
    if (!match) {
      return line
    }
    const body = match[2]
    const cut = body.indexOf(SEPARATOR)
    const head = cut === -1 ? body : body.slice(0, cut)
    if (!names(head, from)) {
      return line
    }
    changed = true
    const now = to.address ? `\`${to.address}\` (${to.sessionId})` : to.sessionId
    const was = from.address ?? from.sessionIds[0] ?? ''
    const rest = cut === -1 ? '' : body.slice(cut)
    return `${match[1]}${now} (was: \`${was}\`, ${stamp(at)})${rest}`
  })
  return changed ? lines.join('\n') : null
}

/** Rewrites the Lead line in every plan of `<hq>/runs` that names `from` — only in `only` (file names or
 *  paths) when given; returns the files changed. */
export async function hqRewritePlanLeads(
  hqPath: string,
  from: HqPlanLead,
  to: { address: string | null; sessionId: string },
  at: number,
  dryRun: boolean,
  only?: readonly string[]
): Promise<string[]> {
  const runs = join(hqPath, 'runs')
  const names = await readdir(runs).catch(() => [] as string[])
  const changed: string[] = []
  for (const name of names.filter((entry) => entry.endsWith('.md')).sort()) {
    const path = join(runs, name)
    // Why matched against the listing: a name from the command line never reaches past HQ/runs.
    if (only && !only.some((wanted) => wanted === name || wanted === path)) {
      continue
    }
    const text = await readFile(path, 'utf8').catch(() => null)
    const next = text === null ? null : hqRewriteLeadLines(text, from, to, at)
    if (next === null) {
      continue
    }
    if (!dryRun) {
      // Why: written aside and renamed, so a Lead reading its plan never sees half a file.
      await writeFile(`${path}.tmp`, next)
      await rename(`${path}.tmp`, path)
    }
    changed.push(path)
  }
  return changed
}
