import { createHash } from 'node:crypto'
import { HQ_MR_HOST } from '../../shared/hq-mr-watch'
import { getSlackReaderMetadata, hasSlackReaderToken } from '../slack/slack-reader-token-store'

export function incomingDigest(fields: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

export function incomingSlackAccount(): string | undefined {
  const reader = getSlackReaderMetadata()
  return reader?.teamId && reader.user.id && hasSlackReaderToken()
    ? incomingDigest(['slack', reader.teamId, reader.user.id])
    : undefined
}

export function incomingGitLabAccount(user: unknown): string | undefined {
  const id = user && typeof user === 'object' ? Reflect.get(user, 'id') : null
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0
    ? incomingDigest(['gitlab', HQ_MR_HOST, String(id)])
    : undefined
}
