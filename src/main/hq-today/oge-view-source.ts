// Custom build (oge-view): OGE's last answer, held in main so the Mac, the phone, the RPC and the push count
// all draw from the same one. Read only while the owner's switch says `oge`.
import { randomUUID } from 'node:crypto'
import type { OgeAnswer, OgeChatOpen, OgeWhy } from '../../shared/oge-answer'
import type { CustomBuildSettings } from '../../shared/custom-build-settings'
import { hqRouterModeOf } from '../../shared/hq-router-mode'
import { ogeAnswerAt, readOgeFile, type OgeFile } from './oge-hints'
import { ogePolicyAt, readOgeRoutingPolicy, type OgeViewPolicy } from './oge-routing-policy'

const EVERY_MS = 5_000

type EngineSettings = Pick<
  CustomBuildSettings,
  'hqRouterEngine' | 'hqRouterMode' | 'hqRouterModeAt' | 'hqPath'
>
type PolicySource = { profileId: () => string | null; file: string }
type PolicyContext = { profileId: string; hqPath: string; modeAt: number }

let settings: () => EngineSettings = () => ({})
/** Null: not read since the switch was turned to `oge`. */
let last: OgeFile | null = null
let source: string | undefined
let wasOn = false
let policyContext: () => PolicyContext | null = () => null
let cachedPolicy: (OgeViewPolicy & { context: PolicyContext }) | null = null

const sameContext = (before: PolicyContext | null, after: PolicyContext | null): boolean =>
  before?.profileId === after?.profileId &&
  before?.hqPath === after?.hqPath &&
  before?.modeAt === after?.modeAt

export function ogeViewPolicyNow(now = Date.now()): OgeViewPolicy | null {
  if (
    cachedPolicy &&
    (!sameContext(cachedPolicy.context, policyContext()) || !ogePolicyAt(cachedPolicy, now))
  ) {
    cachedPolicy = null
  }
  return cachedPolicy
}

/** Null: the old router, also until the file is first read. */
export function ogeAnswerNow(now = Date.now()): OgeAnswer | null {
  return last && settings().hqRouterEngine === 'oge' ? ogeAnswerAt(last, now) : null
}

/** Whether OGE's view was on since the start: a phone may still show its cards after the switch back. */
export const ogeViewWasOn = (): boolean => wasOn

/** Why the cards are drawn the old way although the switch says `oge`. */
export function ogeWhyNow(): OgeWhy | null {
  const answer = ogeAnswerNow()
  return !answer || answer.ok ? null : answer.why
}

/** What OGE says now, also while the old router draws the cards: only to compare the two. */
export async function ogeAnswerForLog(): Promise<OgeAnswer> {
  return ogeAnswerNow() ?? ogeAnswerAt(await readOgeFile(source), Date.now())
}

export type OgeViewWatch = { check(): Promise<void>; stop(): void; invalidatePolicy(): boolean }

/** `onChange`: the cards may look different although nothing was written to the inbox. */
export function watchOgeView(
  read: () => EngineSettings,
  onChange: () => void,
  file?: string,
  isOpen: OgeChatOpen = () => null,
  policySource?: PolicySource
): OgeViewWatch {
  settings = read
  source = file
  cachedPolicy = null
  policyContext = () => {
    const current = read()
    const mode = hqRouterModeOf(current)
    if (
      !policySource ||
      current.hqRouterEngine !== 'oge' ||
      current.hqRouterMode !== 'manual' ||
      mode.mode !== 'manual' ||
      typeof current.hqPath !== 'string' ||
      !current.hqPath
    ) {
      return null
    }
    const profileId = policySource.profileId()
    return profileId ? { profileId, hqPath: current.hqPath, modeAt: mode.at } : null
  }
  // Why with the closed chats: a chat can close while OGE's answer stays the same.
  const look = (): string => {
    const answer = ogeAnswerNow()
    const chats = answer?.ok ? Object.values(answer.hints).flatMap(({ chat }) => chat ?? []) : []
    const policy = ogeViewPolicyNow()
    const chatStates = [...new Set(chats)].flatMap((chat) => {
      const open = isOpen(chat)
      return open === false || (policy && open === true) ? [[chat, open]] : []
    })
    return JSON.stringify([answer, chatStates, policy?.revision])
  }
  let shown = look()
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let policyRead = 0
  const invalidatePolicy = (): boolean => {
    const hadPolicy = cachedPolicy !== null
    policyRead++
    cachedPolicy = null
    return hadPolicy
  }
  const check = async (): Promise<void> => {
    const readId = ++policyRead
    const context = policyContext()
    ogeViewPolicyNow()
    if (read().hqRouterEngine === 'oge') {
      const [next, policy] = await Promise.all([
        readOgeFile(file),
        context &&
          policySource &&
          readOgeRoutingPolicy(policySource.file, context.profileId, context.hqPath)
      ])
      if (stopped) {
        return
      }
      if (readId === policyRead) {
        if (!context || !policy || !sameContext(context, policyContext())) {
          cachedPolicy = null
        } else if (cachedPolicy?.since !== policy.since || cachedPolicy.until !== policy.until) {
          cachedPolicy = { ...policy, context, revision: randomUUID() }
        }
      }
      // Why asked again: the switch may have been turned back while the file was read.
      last = read().hqRouterEngine === 'oge' ? next : null
      wasOn ||= last !== null
    } else {
      // Why: turned on again, an old read would show its reason before the file is read.
      last = null
    }
    const now = look()
    if (now !== shown) {
      shown = now
      onChange()
    }
  }
  const tick = (): void => {
    void check()
      .catch((error: unknown) => console.warn('[oge-view] check failed:', error))
      .finally(() => {
        if (!stopped) {
          timer = setTimeout(tick, EVERY_MS)
          timer.unref()
        }
      })
  }
  tick()
  return {
    check,
    invalidatePolicy,
    stop: () => {
      stopped = true
      clearTimeout(timer)
      settings = () => ({})
      last = null
      wasOn = false
      invalidatePolicy()
      policyContext = () => null
    }
  }
}
