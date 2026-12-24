// Custom build (work-on-phone): what the Board says about a block of chats — the
// Mac's screen draws it and the publisher sends it to the phone.
import type { HqChatItem } from '../hq/hq-chat-list'
import type { HqPlusTreeRow } from './hq-plus-chat-tree'
import { hqPlusWorkTopic } from '../../../../../shared/hq-work-topic'
import type { HqPlusWorkRun } from './hq-plus-work-view'
import type { HqPlusWorkActions } from './HqPlusWork'

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

export function hqPlusRunCount(run: HqPlusWorkRun): string {
  const workers = run.rows.filter((row) => row.depth > 0 && !row.earlier).length
  return workers ? plural(workers, 'worker', 'workers') : plural(run.counts.chats, 'chat', 'chats')
}

/** Custom build (hq-plus-draft-status): the group's counts stay by the real state; drafts get their own. */
export function hqPlusDraftCount(
  rows: readonly HqPlusTreeRow[],
  actions: Pick<HqPlusWorkActions, 'draftOf'>
): string | null {
  const count = rows.filter((row) => actions.draftOf?.(row.item)?.trim()).length
  return count > 0 ? plural(count, 'draft', 'drafts') : null
}

/** What the chats without a lead add up to. */
export function hqPlusLooseCount(
  loose: readonly HqPlusTreeRow[],
  actions: Pick<HqPlusWorkActions, 'draftOf'>
): string {
  const working = loose.filter((row) => row.item.group === 'working').length
  return [
    plural(loose.length, 'chat', 'chats'),
    working > 0 ? `${working} working` : null,
    hqPlusDraftCount(loose, actions)
  ]
    .filter(Boolean)
    .join(' · ')
}

/** The chat a block's heading names and opens. */
export function hqPlusRunHead(run: HqPlusWorkRun): HqChatItem | null {
  return run.hub ?? run.rows[0]?.item ?? null
}

export function hqPlusRunHeading(
  run: HqPlusWorkRun,
  head: HqChatItem,
  title: string,
  actions: Pick<HqPlusWorkActions, 'planTitleOf' | 'slugOf'>
): { title: string; projects: string; hint: string } {
  const topic = actions.planTitleOf?.(head)?.trim() || hqPlusWorkTopic(title)
  const projects = [...new Set(run.rows.map(({ item }) => actions.slugOf(item)))]
  const named = projects.filter((name) => name.toLowerCase() !== 'hq')
  const shown = named.length ? named : projects
  return {
    title: topic,
    projects: `${shown.slice(0, 2).join(' · ')}${shown.length > 2 ? ` +${shown.length - 2}` : ''}`,
    hint: `${projects.join(' · ')} — ${topic}`
  }
}

export function hqPlusRunSummary(
  { counts, rows }: HqPlusWorkRun,
  actions: Pick<HqPlusWorkActions, 'draftOf'>
): string {
  return [
    plural(counts.chats, 'chat', 'chats'),
    plural(counts.projects, 'project', 'projects'),
    counts.working > 0 ? `${counts.working} working` : null,
    counts.needsYou > 0 ? `${counts.needsYou} needs you` : null,
    hqPlusDraftCount(rows, actions)
  ]
    .filter(Boolean)
    .join(' · ')
}
