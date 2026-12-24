import { parseClickUpWaitingRef } from '../../../shared/hq-clickup-waiting-source'
import { mrsLinked } from '../works/work-sources'

/** Services whose comments Orca+ cards. A service is no channel: the place of a line is its MR or task. */
export const SERVICES: readonly string[] = ['gitlab', 'clickup']
export const isService = (channel: string): boolean => SERVICES.includes(channel)

type Place = { channel: string; root: string | null; ts: string }

/** The key Orca+ files the same talk under: `gitlab:<repo>!<iid>`, `clickup:<task>`, `slack:<channel>:<thread>`. */
export const placeKey = ({ channel, root, ts }: Place): string =>
  `${isService(channel) ? '' : 'slack:'}${channel}:${root ?? ts}`

/** The MR or task a link points at; null when it cannot be told, and then the line stands alone. */
export function serviceRoot(channel: string, url: string | null): string | null {
  if (channel === 'gitlab') {
    const linked = mrsLinked(url ?? '')[0]
    return linked ? `${linked.repo.slice(linked.repo.indexOf('/') + 1)}!${linked.mr}` : null
  }
  const ref = parseClickUpWaitingRef(url)
  return ref && 'taskRef' in ref ? ref.taskRef : null
}

/** Orca+ files one task under its inner id or under `DEV-N`; the signature of the card names the second. */
export const taskNamed = (source: string | null): string | null =>
  /^[A-Z]+-\d+(?=:|$)/.exec(source ?? '')?.[0] ?? null
