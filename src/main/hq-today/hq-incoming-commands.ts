import { incomingPacket, changeFlags } from './hq-incoming-packet'
export { incomingPacket, changeFlags } from './hq-incoming-packet'
import { randomBytes } from 'node:crypto'
import type {
  IncomingReviewRequest,
  IncomingReviewResult,
  IncomingReview
} from '../../shared/hq-incoming-review'
import type { IncomingRoute } from './hq-incoming-scope'
import { incomingHash } from './hq-incoming-hold'

type Request = Extract<IncomingReviewRequest, { type: 'preview' }>
type Result = IncomingReviewResult
type Refusal = { ok: false; reason: string }
export type VerifiedSource = {
  ok: true
  account: string
  version: string
  identity: string
  current: () => boolean
}
type ReviewSnapshot = {
  review: IncomingReview
  routes: IncomingRoute[]
  current: (targetId?: string) => boolean
  input: { origin: { sourceAccount?: string } }
}
type Dependencies<T extends ReviewSnapshot> = {
  inspect: (id: string) => Promise<T | null>
  verify: (snapshot: T) => Promise<VerifiedSource | Refusal>
  check: (snapshot: T, route: IncomingRoute) => Promise<(() => boolean) | null>
  send: (
    snapshot: T,
    route: IncomingRoute,
    packet: string,
    changes: number,
    valid: () => boolean
  ) => Promise<Result>
  previous?: (snapshot: T) => Promise<Result | null>
  skip: (snapshot: T) => boolean
  status: (id: string) => Promise<Result>
  now: () => number
}
type Pending = { request: Request; expires: number; stamp: string; caller: number }
export const changed: Result = {
  kind: 'changed',
  message: 'Сообщение, дело или адресат изменились. Откройте актуальную версию.'
}
export const denied: Result = {
  kind: 'denied',
  message: 'Проверьте сообщение на Board в локальном приложении.'
}
export const unavailable: Result = {
  kind: 'unavailable',
  message: 'Проверка источника или чата не завершена. Проверьте статус передачи.'
}

export function incomingCommands<T extends ReviewSnapshot>(deps: Dependencies<T>) {
  const pending = new Map<string, Pending>()
  async function resolve(request: Request) {
    const snapshot = await deps.inspect(request.itemId)
    if (
      !snapshot ||
      snapshot.review.revision !== request.revision ||
      snapshot.review.blockers.length ||
      !request.body.trim() ||
      snapshot.review.state !== 'open'
    ) {
      return null
    }
    if (await deps.previous?.(snapshot)) {
      return null
    }
    const route = snapshot.routes.find(
      (r) => r.target.id === request.target && r.target.workId === request.workId
    )
    if (!route || !snapshot.review.targets.some((t) => t.id === route.target.id)) {
      return null
    }
    const check = await deps.check(snapshot, route)
    if (!check || !check() || !snapshot.current()) {
      return null
    }
    const source = await deps.verify(snapshot)
    if (!source.ok) {
      return { error: source.reason }
    }
    const packet = incomingPacket(snapshot.review, route.target, request.body, request.note)
    if (!packet || packet.length > 24000) {
      return {
        error: 'Слишком длинный текст или небезопасные управляющие символы. Проверьте оригинал.'
      }
    }
    if (
      !source.identity ||
      !source.version ||
      !source.account ||
      source.account !== snapshot.input.origin.sourceAccount
    ) {
      return null
    }
    const valid = () => source.current() && check() && snapshot.current(route.target.id)
    if (!valid()) {
      return null
    }
    const stamp = incomingHash(
      source.account,
      source.version,
      source.identity,
      snapshot.review.revision,
      route,
      packet
    )
    return { stamp, route, packet, snapshot, valid }
  }
  return {
    clear: () => pending.clear(),
    async run(
      request: IncomingReviewRequest,
      caller: number,
      stillTrusted: () => boolean
    ): Promise<Result> {
      if (!stillTrusted()) {
        return denied
      }
      for (const [key, p] of pending) {
        if (p.expires <= deps.now()) {
          pending.delete(key)
        }
      }
      if (request.type === 'status') {
        return deps.status(request.itemId)
      }
      if (request.type === 'inspect' || request.type === 'skip') {
        const snapshot = await deps.inspect(request.itemId)
        if (!snapshot || !stillTrusted()) {
          return changed
        }
        const previous = snapshot.review.state === 'open' ? await deps.previous?.(snapshot) : null
        if (!stillTrusted()) {
          return denied
        }
        if (previous) {
          if (request.type === 'skip') {
            return previous
          }
          const review = snapshot.review
          return {
            kind: 'review',
            review: {
              ...review,
              state: 'unknown',
              suggested: null,
              targets: [],
              canSkip: false,
              blockers: [
                ...review.blockers,
                'message' in previous ? previous.message : 'Проверьте прежнюю передачу.'
              ]
            }
          }
        }
        if (request.type === 'inspect') {
          return { kind: 'review', review: snapshot.review }
        }
        if (
          !snapshot.review.canSkip ||
          request.revision !== snapshot.review.revision ||
          !snapshot.current()
        ) {
          return changed
        }
        return deps.skip(snapshot)
          ? { kind: 'skipped', message: 'Пропущено. Сообщение осталось локально.' }
          : changed
      }
      if (request.type === 'preview') {
        const result = await resolve(request)
        if (!result || !stillTrusted()) {
          return changed
        }
        if ('error' in result) {
          return { kind: 'unavailable', message: result.error ?? 'Проверьте источник сообщения.' }
        }
        for (const [id, p] of pending) {
          if (p.request.itemId === request.itemId) {
            pending.delete(id)
          }
        }
        if (pending.size >= 32) {
          pending.clear()
        }
        const token = randomBytes(32).toString('hex')
        const expires = deps.now() + 120000
        pending.set(token, { request, expires, stamp: result.stamp, caller })
        return {
          kind: 'preview',
          packet: result.packet,
          target: result.route.target,
          expires,
          token
        }
      }
      if (request.type !== 'confirm') {
        return denied
      }
      const saved = pending.get(request.token)
      pending.delete(request.token)
      if (!saved || saved.caller !== caller || saved.expires <= deps.now()) {
        return changed
      }
      const result = await resolve(saved.request)
      if (!result || 'error' in result || result.stamp !== saved.stamp) {
        return changed
      }
      const valid = () => stillTrusted() && saved.expires > deps.now() && result.valid()
      if (!valid()) {
        return changed
      }
      const { body, note } = saved.request
      return deps.send(
        result.snapshot,
        result.route,
        result.packet,
        changeFlags(result.snapshot.review, result.route.target, body, note),
        valid
      )
    }
  }
}
