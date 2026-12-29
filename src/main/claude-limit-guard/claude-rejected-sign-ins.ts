// Custom build (claude-limit-guard): the accounts whose sign-in the API rejected, kept until the
// sign-in is fixed: they are no switch target, and their card stays open.
import { readFileSync } from 'node:fs'
import type { ClaudeRejectedSignIn } from '../../shared/claude-rejected-sign-in'
import { writeFileAtomically } from '../filesystem/atomic-file-publication'

export type ClaudeRejectedSignInsFile = {
  load: () => ClaudeRejectedSignIn[]
  save: (rejected: ClaudeRejectedSignIn[]) => void
}

// Why: an answer to a request sent before the refusal can still arrive; it proves nothing.
const ANSWER_COUNTS_AFTER_MS = 5 * 60_000

/** When the account last signed in; null for a sign-in Orca does not date, undefined once removed. */
export type ClaudeSignedInAt = (accountId: string | null) => number | null | undefined

let rejectedNow: () => ClaudeRejectedSignIn[] = () => []

/** For the switches made outside the guard. */
export function claudeRejectedSignInsNow(): ClaudeRejectedSignIn[] {
  return rejectedNow()
}

export function publishClaudeRejectedSignIns(list: () => ClaudeRejectedSignIn[]): void {
  rejectedNow = list
}

export function createClaudeRejectedSignIns(deps: {
  signedInAt: ClaudeSignedInAt
  /** The one answer to whose login an account runs on: its own id, or null for the system default's.
   *  A refusal is stored, lifted and looked up by it, never by the name it arrived under. */
  loginOf: (accountId: string | null) => string | null
  accountIds: () => readonly string[]
  file?: ClaudeRejectedSignInsFile
  onChanged: () => void
}) {
  const rejected = new Map<string | null, ClaudeRejectedSignIn>()
  const lastRefusedAt = new Map<string | null, number>()
  for (const saved of deps.file?.load() ?? []) {
    const sign = { ...saved, accountId: deps.loginOf(saved.accountId) }
    rejected.set(sign.accountId, sign)
    lastRefusedAt.set(sign.accountId, sign.at)
  }

  const changed = (): void => {
    deps.file?.save([...rejected.values()])
    deps.onChanged()
  }

  return {
    list: (): ClaudeRejectedSignIn[] => {
      if (rejected.size === 0) {
        return []
      }
      const logins = [null, ...deps.accountIds()].map((id) => ({ id, login: deps.loginOf(id) }))
      return [...rejected.values()].map((sign) => ({
        ...sign,
        names: logins.filter(({ login }) => login === sign.accountId).map(({ id }) => id)
      }))
    },

    reject(name: string | null, at: number, activeAccountId: string | null): void {
      const accountId = deps.loginOf(name)
      lastRefusedAt.set(accountId, at)
      const known = rejected.get(accountId)
      const active = accountId === deps.loginOf(activeAccountId)
      // Why: selected again and refused again is a new rejection; an agent left behind is the old one.
      if (known && !(active && (known.switchedAt ?? 0) > known.at)) {
        return
      }
      rejected.set(
        accountId,
        active
          ? { accountId, at, ...(known && { switchedAt: known.switchedAt }) }
          : { accountId, at, movedTo: activeAccountId }
      )
      changed()
    },

    switchedTo(accountId: string | null, at: number): void {
      const login = deps.loginOf(accountId)
      for (const sign of rejected.values()) {
        const movedTo = sign.accountId === login ? undefined : accountId
        rejected.set(sign.accountId, { ...sign, switchedAt: at, movedTo })
      }
      if (rejected.size > 0) {
        changed()
      }
    },

    /** The API answered an agent on this account. */
    answered(name: string | null, at: number): void {
      if (rejected.size === 0) {
        return
      }
      const accountId = deps.loginOf(name)
      if (
        at - (lastRefusedAt.get(accountId) ?? 0) >= ANSWER_COUNTS_AFTER_MS &&
        rejected.delete(accountId)
      ) {
        changed()
      }
    },

    /** The owner says the sign-ins are fixed. */
    clear(): void {
      if (rejected.size > 0) {
        rejected.clear()
        changed()
      }
    },

    /** Drops accounts signed in again since, or removed. */
    refresh(): void {
      const settled = [...rejected.values()].filter((sign) => {
        const signedInAt = deps.signedInAt(sign.accountId)
        return signedInAt === undefined || (signedInAt !== null && signedInAt > sign.at)
      })
      settled.forEach((sign) => rejected.delete(sign.accountId))
      if (settled.length > 0) {
        changed()
      }
    }
  }
}

function isAccountId(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function readSavedSignIn(entry: unknown): ClaudeRejectedSignIn[] {
  if (!entry || typeof entry !== 'object') {
    return []
  }
  const accountId: unknown = Reflect.get(entry, 'accountId')
  const at: unknown = Reflect.get(entry, 'at')
  const movedTo: unknown = Reflect.get(entry, 'movedTo')
  const switchedAt: unknown = Reflect.get(entry, 'switchedAt')
  return isAccountId(accountId) && typeof at === 'number' && Number.isFinite(at)
    ? [
        {
          accountId,
          at,
          ...(isAccountId(movedTo) ? { movedTo } : {}),
          ...(typeof switchedAt === 'number' && Number.isFinite(switchedAt) ? { switchedAt } : {})
        }
      ]
    : []
}

export function createClaudeRejectedSignInsFile(filePath: string): ClaudeRejectedSignInsFile {
  return {
    load: () => {
      try {
        const saved: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
        return Array.isArray(saved) ? saved.flatMap(readSavedSignIn) : []
      } catch {
        // Missing or damaged: no sign-in is known to be rejected.
        return []
      }
    },
    save: (rejected) => {
      try {
        writeFileAtomically(filePath, `${JSON.stringify(rejected)}\n`)
      } catch (error) {
        console.warn('[claude-limit-guard] could not save the rejected sign-ins:', error)
      }
    }
  }
}
