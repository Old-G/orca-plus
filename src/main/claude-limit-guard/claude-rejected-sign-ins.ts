// Custom build (claude-limit-guard): the accounts whose sign-in the API rejected, kept until the
// sign-in is fixed: they are no switch target, and their card stays open.
import { readFileSync } from 'node:fs'
import type { ClaudeManagedAccount } from '../../shared/agent-accounts/managed-account-types'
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

/** An account that runs on the system default's login is refused and repaired together with it. */
export function claudeNamesOfOneLogin(
  accountId: string | null,
  accounts: readonly Pick<ClaudeManagedAccount, 'id' | 'managedAuthRuntime'>[],
  onSystemDefault: (accountId: string) => boolean
): (string | null)[] {
  if (accountId !== null && !onSystemDefault(accountId)) {
    return []
  }
  const sharing = accounts.filter(
    (account) => account.managedAuthRuntime !== 'wsl' && onSystemDefault(account.id)
  )
  return [null, ...sharing.map((account) => account.id)].filter((id) => id !== accountId)
}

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
  /** Asked at every read: a separate sign-in ends the sharing. */
  otherNames?: (accountId: string | null) => (string | null)[]
  file?: ClaudeRejectedSignInsFile
  onChanged: () => void
}) {
  const rejected = new Map<string | null, ClaudeRejectedSignIn>()
  const lastRefusedAt = new Map<string | null, number>()
  for (const sign of deps.file?.load() ?? []) {
    rejected.set(sign.accountId, sign)
    lastRefusedAt.set(sign.accountId, sign.at)
  }

  const changed = (): void => {
    deps.file?.save([...rejected.values()])
    deps.onChanged()
  }

  return {
    list: (): ClaudeRejectedSignIn[] =>
      [...rejected.values()].map((sign) => {
        const otherNames = deps.otherNames?.(sign.accountId) ?? []
        return otherNames.length > 0 ? { ...sign, otherNames } : sign
      }),

    reject(accountId: string | null, at: number, activeAccountId: string | null): void {
      lastRefusedAt.set(accountId, at)
      const known = rejected.get(accountId)
      const active = accountId === activeAccountId
      // Why: selected again and refused again is a new rejection; an agent left behind is the old one.
      if (known && !(active && (known.switchedAt ?? 0) > known.at)) {
        return
      }
      const onSystemDefault = deps.otherNames?.(accountId).includes(null) === true
      rejected.set(accountId, {
        accountId,
        at,
        ...(onSystemDefault && { onSystemDefault }),
        ...(active ? known && { switchedAt: known.switchedAt } : { movedTo: activeAccountId })
      })
      changed()
    },

    switchedTo(accountId: string | null, at: number): void {
      for (const sign of rejected.values()) {
        const movedTo = sign.accountId === accountId ? undefined : accountId
        rejected.set(sign.accountId, { ...sign, switchedAt: at, movedTo })
      }
      if (rejected.size > 0) {
        changed()
      }
    },

    /** The API answered an agent on this account. */
    answered(accountId: string | null, at: number): void {
      if (rejected.size === 0) {
        return
      }
      const names = [accountId, ...(deps.otherNames?.(accountId) ?? [])]
      const refusedAt = Math.max(...names.map((name) => lastRefusedAt.get(name) ?? 0))
      if (at - refusedAt < ANSWER_COUNTS_AFTER_MS) {
        return
      }
      if (names.filter((name) => rejected.delete(name)).length > 0) {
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
      for (const { accountId, onSystemDefault, movedTo, ...refusal } of settled) {
        rejected.delete(accountId)
        if (onSystemDefault && !rejected.has(null)) {
          rejected.set(null, { ...refusal, accountId: null, ...(movedTo && { movedTo }) })
          lastRefusedAt.set(null, Math.max(refusal.at, lastRefusedAt.get(null) ?? 0))
        }
      }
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
  const onSystemDefault: unknown = Reflect.get(entry, 'onSystemDefault')
  return isAccountId(accountId) && typeof at === 'number' && Number.isFinite(at)
    ? [
        {
          accountId,
          at,
          ...(isAccountId(movedTo) ? { movedTo } : {}),
          ...(typeof switchedAt === 'number' && Number.isFinite(switchedAt) ? { switchedAt } : {}),
          ...(onSystemDefault === true ? { onSystemDefault } : {})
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
