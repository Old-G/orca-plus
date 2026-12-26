import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import { addInboxItem, listInbox, syncInboxKind } from '../orca-plus/pulse/pulse-inbox'
import { setInboxCard } from '../orca-plus/pulse/pulse-inbox-card'
import { intakeTurn, showTurnBadges } from './hq-intake-turn'
import { pollHqSlackIntake, type HqSlackIntakeDeps } from './hq-slack-intake'
import { projectReceiptPass } from './hq-project-receipts'
import { c, card, hqPath, scope, type World } from './hq-router-test-world'

/** The real poll, inbox and receipts; `meanwhile` runs between the poll's reading and its writing. */
export function desk(w: World) {
  const rows = () => listInbox(c, { kind: HQ_INTAKE_KIND })
  const { turns } = w.runtime.pulseIntake()
  Object.assign(w.runtime, {
    pulseListInbox: (includeDone: boolean, options = {}) =>
      listInbox(c, { includeDone, ...options }),
    pulseSetInboxCard: (id: string, change: Parameters<typeof setInboxCard>[2]) =>
      setInboxCard(c, id, change)
  })
  const settle = projectReceiptPass(w.runtime, () => hqPath)
  return {
    cards: () => rows().map((row) => readHqIntake(row.refId)!),
    row: (ts: string) => rows().find((row) => readHqIntake(row.refId)?.ts === ts)!,
    add: (input: HqIntake) =>
      addInboxItem(c, { ...hqIntakeBellItem(input), kind: HQ_INTAKE_KIND }).record,
    /** The router's own queued send. */
    claim: (input: HqIntake) =>
      turns.claim(input, { operation: 'op', message: 'op', chat: 'lead', scope: scope.key }, true),
    settle: async (state: 'accepted' | 'rejected') => {
      w.state.settled = state
      await settle()
    },
    poll: async (
      read: { said?: HqIntake[]; ledger?: HqIntake[]; deps?: Partial<HqSlackIntakeDeps> },
      meanwhile: () => unknown = () => {}
    ) => {
      const writes: (() => void)[] = []
      await pollHqSlackIntake({
        read: async (run) =>
          run({
            marked: async () => ({ drafts: [], complete: true }),
            mentioned: async () => read.said ?? []
          }),
        raised: () =>
          new Map(
            listInbox(c, { kind: HQ_INTAKE_KIND, includeDone: true }).map((row) => [
              row.dedupeKey!,
              row.refId
            ])
          ),
        guess: async () => ({ repoId: null, project: null, summary: '' }),
        ...(read.ledger ? { ledgerCards: () => read.ledger! } : {}),
        open: () => new Map(rows().map((row) => [row.dedupeKey!, row.refId])),
        sync: (kind, items, seen) =>
          void writes.push(() => {
            syncInboxKind(c, kind, items, seen)
            showTurnBadges(w.runtime)
          }),
        now: Date.now,
        ...read.deps
      })
      await meanwhile()
      writes.forEach((write) => write())
    }
  }
}
export const said = (ts: string, extra: Partial<HqIntake> = {}) =>
  card({
    ts,
    via: 'mention',
    directRequest: true,
    route: undefined,
    sourceScope: scope.key,
    ...extra
  })
export const ownerSend = (w: World, input: HqIntake) =>
  intakeTurn(w.runtime, {
    card: input,
    scope: scope.key,
    owner: true,
    target: 'lead',
    prompt: 'Check',
    validate: () => {}
  })
