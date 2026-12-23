// Custom build (owner 23.12): the hub's MCP journals each step of an MR — a new version, an approval, a
// withdrawal — as a comment under the account of the person who took it. It tells, it asks nothing.
import { isIncomingReview } from '../../shared/hq-incoming-review'
import { readHqIntake } from '../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../shared/pulse-types'

const SIGNATURE = '<sub>Журнал MCP к hub: запись о шаге, не обсуждение.</sub>'
/** Why the head too: a person's words above a pasted entry end with its signature as well. */
const HEAD =
  /^(?:<!-- hub-mcp[^>]*-->\s*)?\*\*(?:Новая версия `|Согласовано и влито\.|Согласовано, вливаю\.|Отозвано: )/u

export function hqGitLabNames(body: string, username: string): boolean {
  const name = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^\\w.-])@${name}(?![\\w-]|\\.\\w)`, 'i').test(body)
}

/** A journal entry with nothing for the owner; one that names him is his to read. */
export function isHqGitLabHubStep(body: string, owner: string): boolean {
  const text = body.trim()
  return (
    HEAD.test(text) && text.split('\n').at(-1)?.trim() === SIGNATURE && !hqGitLabNames(text, owner)
  )
}

/** Open «Where to?» cards raised for journal entries before this rule. */
export function hqGitLabStepCards(
  items: readonly PulseInboxItem[],
  owner: string
): { id: string; link: string }[] {
  return items.flatMap((item) => {
    const card = item.doneAt === null && !isIncomingReview(item) ? readHqIntake(item.refId) : null
    return card?.channel === 'gitlab' &&
      card.permalink &&
      !card.sent &&
      !card.taken &&
      !card.pasted &&
      !card.deliveryPending &&
      isHqGitLabHubStep(card.text, owner)
      ? [{ id: item.id, link: card.permalink }]
      : []
  })
}
