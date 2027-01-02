import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { OgeHint } from '../../shared/oge-answer'
import type { PulseInboxItem } from '../../shared/pulse-types'

const RULE = 'keep-new-dm-v1'
const MAX_BYTES = 2048
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

export const OGE_KEEP_NEW_REASON = 'og:keep-new-dm-v1'
type OgePolicyWindow = { since: number; until: number }
export type OgeViewPolicy = OgePolicyWindow & { revision: string }

export const localOgeRoutingPolicyFile = (): string =>
  join(homedir(), 'Library', 'Application Support', 'OG Plus Preview', 'og-routing-v1.json')

export const ogePolicyAt = ({ since, until }: OgePolicyWindow, now: number): boolean =>
  since <= now && now < until

const sameFile = (a: Stats, b: Stats): boolean => a.dev === b.dev && a.ino === b.ino

async function readPrivatePolicy(file: string, uid: number): Promise<string | null> {
  const dir = dirname(file)
  const privateDir = (stat: Stats): boolean =>
    stat.isDirectory() && stat.uid === uid && (stat.mode & 0o7777) === 0o700
  const privateFile = (stat: Stats): boolean =>
    stat.isFile() && stat.uid === uid && stat.nlink === 1 && (stat.mode & 0o7777) === 0o600
  const parent = await lstat(dir)
  if (!privateDir(parent) || !privateFile(await lstat(file))) {
    return null
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await handle.stat()
    if (!privateFile(before) || before.size > MAX_BYTES) {
      return null
    }
    const bytes = Buffer.alloc(MAX_BYTES + 1)
    let length = 0
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length)
      if (bytesRead === 0) {
        break
      }
      length += bytesRead
    }
    const after = await lstat(file)
    const directory = await lstat(dir)
    if (
      length > MAX_BYTES ||
      length !== before.size ||
      length !== after.size ||
      !privateFile(after) ||
      !sameFile(before, after) ||
      before.ctimeMs !== after.ctimeMs ||
      !privateDir(directory) ||
      !sameFile(directory, parent)
    ) {
      return null
    }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(0, length)
    )
  } finally {
    await handle.close()
  }
}

export async function readOgeRoutingPolicy(
  file: string,
  profileId: string,
  hqPath: string
): Promise<OgePolicyWindow | null> {
  const uid = process.getuid?.()
  if (uid === undefined || !profileId || !hqPath) {
    return null
  }
  try {
    const text = await readPrivatePolicy(file, uid)
    if (text === null || /[\r\n]/.test(text.replace(/\r?\n$/, ''))) {
      return null
    }
    const value: unknown = JSON.parse(text)
    // The six accepted members have no colons in their keys or values. Count separators before JSON.parse can hide a duplicate.
    if (
      !value ||
      typeof value !== 'object' ||
      Object.keys(value).length !== 6 ||
      text.split(':').length !== 7
    ) {
      return null
    }
    const scope = createHash('sha256')
      .update(JSON.stringify([profileId, hqPath]))
      .digest('hex')
    const since: unknown = Reflect.get(value, 'since')
    const until: unknown = Reflect.get(value, 'until')
    if (
      Reflect.get(value, 'v') !== 1 ||
      Reflect.get(value, 'rule') !== RULE ||
      Reflect.get(value, 'mode') !== 'manual' ||
      Reflect.get(value, 'scope') !== scope ||
      typeof since !== 'number' ||
      typeof until !== 'number' ||
      !Number.isSafeInteger(since) ||
      !Number.isSafeInteger(until) ||
      since <= 0 ||
      until - since > MAX_AGE_MS ||
      !ogePolicyAt({ since, until }, Date.now())
    ) {
      return null
    }
    return { since, until }
  } catch {
    return null
  }
}

export function keepNewOgeRef(
  head: PulseInboxItem,
  intake: HqIntake,
  hint: OgeHint,
  policy: OgeViewPolicy
): string | null {
  const { channel, venue, ts, threadTs, route } = intake
  if (
    !head.refId ||
    !ogePolicyAt(policy, head.createdAt) ||
    route?.target !== 'new' ||
    hint.trust !== 'hint' ||
    venue !== 'dm' ||
    !/^D[A-Z0-9]{6,16}$/.test(channel) ||
    !ts.trim() ||
    (threadTs && threadTs !== ts) ||
    intake.conversationId ||
    intake.more?.length ||
    intake.dmParts?.length ||
    intake.aiVia ||
    intake.noStart ||
    route.how === 'question'
  ) {
    return null
  }
  const raw: unknown = JSON.parse(head.refId)
  if (
    !raw ||
    typeof raw !== 'object' ||
    Reflect.get(raw, 'joined') ||
    Reflect.get(raw, 'wholeThread')
  ) {
    return null
  }
  const parts: unknown = Reflect.get(raw, 'dmParts')
  if (
    parts != null &&
    (!Array.isArray(parts) ||
      parts.length > 1 ||
      parts.some(
        (part: unknown) =>
          !part ||
          typeof part !== 'object' ||
          Reflect.get(part, 'ts') !== ts ||
          Reflect.get(part, 'joined') ||
          Reflect.get(part, 'more')?.length ||
          (Reflect.get(part, 'threadTs') && Reflect.get(part, 'threadTs') !== ts)
      ))
  ) {
    return null
  }
  // An older screen can carry the same original route. Give only this rendered decision its own reference.
  const ogeViewRevision = createHash('sha256')
    .update(JSON.stringify([policy.revision, head.createdAt, head.refId, hint]))
    .digest('hex')
  return JSON.stringify({ ...raw, ogeViewRevision })
}
