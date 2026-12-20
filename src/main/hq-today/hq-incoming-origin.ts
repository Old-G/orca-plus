import { incomingHash } from './hq-incoming-hold'

export type IncomingOrigin = {
  sourceAccount?: string
  sourceAuthorId?: string
  sourceProjectId?: number
  sourceUpdatedAt?: string
  sourceThread?: string | null
  sourceQuestionTs?: string
  sourceRecord?: string
  sourceIntent?: 'merge' | 'approve'
}

// Carry proof only between the authenticated reader and the local transaction, never via a card.
const proof = Symbol('incoming origin')
export function withIncomingOrigin<T extends object>(value: T, origin: IncomingOrigin): T {
  if (!origin.sourceAccount) {
    return value
  }
  return { ...value, [proof]: origin }
}
export function incomingOrigin(value: object): IncomingOrigin | undefined {
  return (value as { [proof]?: IncomingOrigin })[proof]
}
export function originKey(channel: string, ts: string) {
  return incomingHash('incoming-origin', channel, ts)
}
