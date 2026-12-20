import type { IncomingProvider } from '../../shared/hq-incoming-review'
import type { HqMrIntent } from '../../shared/hq-mr-watch'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { PulseWaiting } from '../../shared/pulse-types'
import { incomingDigest } from './hq-incoming-source-account'

export type IncomingSourceInput = {
  provider: IncomingProvider
  waiting: PulseWaiting | null
  intake: HqIntake | null
  link: string
  original: string
  author: string
  sourceAccount?: string
  sourceAuthorId?: string
  sourceProjectId?: number
  sourceUpdatedAt?: string
  sourceThread?: string | null
  sourceQuestionTs?: string
  question?: string | null
  sourceIntent?: HqMrIntent
}

export type IncomingSource = {
  ok: true
  version: string
  account: string
  identity: string
  current: () => boolean
  quote?: {
    original: string
    question?: { text: string; link?: string; edited?: boolean } | null
  }
  gitlab?: {
    host: string
    projectId: number
    repo: string
    iid: number
    branch: string | null
    noteId: string | null
  }
}

export type SourceResult = IncomingSource | { ok: false; reason: string }

export function hold(reason: string): SourceResult {
  return { ok: false, reason }
}

export function verified(
  input: IncomingSourceInput,
  account: string,
  coordinates: readonly unknown[],
  content: readonly unknown[],
  connected: () => boolean,
  gitlab?: IncomingSource['gitlab'],
  quote?: IncomingSource['quote']
): SourceResult {
  const observed = performance.now()
  const current = () => {
    try {
      return performance.now() - observed < 10_000 && connected()
    } catch {
      return false
    }
  }
  if (account !== (input.sourceAccount ?? input.intake?.sourceAccount) || !current()) {
    return hold('The source account changed. Review the original message again.')
  }
  const identity = incomingDigest([input.provider, ...coordinates])
  return {
    ok: true,
    account,
    identity,
    version: incomingDigest([identity, account, input.author, input.original, quote, ...content]),
    current,
    ...(quote ? { quote } : {}),
    ...(gitlab ? { gitlab } : {})
  }
}
