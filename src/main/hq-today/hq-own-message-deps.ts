// Custom build (router T1b): the «is it ours» check wired to pulse's send log, the connected accounts and
// the service accounts HQ's config names (`clickup_ignore_authors`, `gitlab_bots`).
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  HQ_SLACK_SCOUT_CONFIG_FILE,
  HQ_SLACK_SCOUT_DIR,
  parseHqScoutConfigValues,
  parseHqSlackScoutTuning
} from '../../shared/hq-slack-scout'
import { getClickUpStatus } from '../clickup/clickup-client'
import type { ClickUpComment, ClickUpTask } from '../../shared/clickup-types'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getSlackReaderStatus } from '../slack/slack-reader'
import { hqOwnMessage, type HqOwnMessage } from './hq-own-message'

async function configText(hqPath: string | null | undefined): Promise<string> {
  return hqPath
    ? readFile(join(hqPath, HQ_SLACK_SCOUT_DIR, HQ_SLACK_SCOUT_CONFIG_FILE), 'utf8').catch(() => '')
    : ''
}

/** The agents' ClickUp accounts: their comments are the owner's side. */
export async function hqOwnClickUpAccounts(
  hqPath: string | null | undefined
): Promise<ReadonlySet<string>> {
  return new Set(parseHqSlackScoutTuning(await configText(hqPath)).clickUpIgnoreAuthors)
}

/** Whether one of our chats wrote this comment under the owner's name. */
export type HqOwnClickUpComment = (
  task: Pick<ClickUpTask, 'id' | 'identifier'>,
  comment: ClickUpComment
) => boolean

export function hqOwnClickUpCommentOf(runtime: OrcaRuntimeService): HqOwnClickUpComment {
  return (task, comment) =>
    runtime.pulseRouter().ourSend({
      channel: 'clickup',
      ts: `comment:${comment.id}`,
      at: comment.createdAt ?? 0,
      text: comment.body,
      targets: [task.id, task.identifier]
    })
}

export function hqOwnMessageFor(store: Store, runtime: OrcaRuntimeService): HqOwnMessage {
  const ids = (...values: (string | null | undefined)[]): Set<string> =>
    new Set(values.flatMap((value) => (value ? [value.toLowerCase()] : [])))
  return hqOwnMessage({
    sent: (channel, ts) => runtime.pulseRouter().aiIsOwnSend(channel, ts),
    marked: (channel, ts) => runtime.pulseRouter().aiOwnerMarked(channel, ts),
    accounts: async (service) => {
      const hqPath = store.getSettings().hqPath
      if (service === 'slack') {
        return ids(getSlackReaderStatus().user?.id)
      }
      if (service === 'clickup') {
        return ids(getClickUpStatus().viewer?.id, ...(await hqOwnClickUpAccounts(hqPath)))
      }
      if (service === 'gitlab') {
        // Why no owner here: the GitLab readers drop the connected account's notes before a card.
        const listed = parseHqScoutConfigValues(await configText(hqPath)).get('gitlab_bots') ?? ''
        return ids(...[...listed.matchAll(/[\w.-]+/g)].map((match) => match[0]))
      }
      return new Set()
    }
  })
}
