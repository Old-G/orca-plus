import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { isFullTrustUIRendererMainFrame } from '../ipc/ui'
import { mainWindowWebContents } from '../window/app-window-registry'
import { incomingReviewRequest, type IncomingReviewResult } from '../../shared/hq-incoming-review'
import { hqMrMentions } from '../../shared/hq-mr-watch'
import { incomingCommands, denied, unavailable } from './hq-incoming-commands'
import { bindIncomingHold } from './hq-incoming-hold'
import { incomingPolicy } from './hq-incoming-policy'
import { incomingDelivery } from './hq-incoming-delivery'
import { prepareIncoming } from './hq-incoming-memory'
import { checkedAddress } from './hq-incoming-scope'
import { refreshIncomingSlack } from './hq-incoming-slack-refresh'
import { refreshPinnedSource } from './hq-incoming-source-refresh'
import { verifyIncomingSource } from './hq-incoming-source'
import { analyzeIncoming } from './hq-incoming-analysis'

export function isPrimaryReviewFrame(event: IpcMainInvokeEvent): boolean {
  return mainWindowWebContents() === event.sender && isFullTrustUIRendererMainFrame(event)
}

export function registerIncomingReview(store: Store, runtime: OrcaRuntimeService) {
  // Register a closed barrier before the first database or settings read.
  bindIncomingHold({ active: () => true, held: () => true })
  try {
    install(store, runtime)
  } catch {
    bindIncomingHold({ active: () => true, held: () => true })
    ipcMain.handle('pulseBell:incomingReview', (event, raw: unknown) => {
      if (!isPrimaryReviewFrame(event)) {
        return denied
      }
      const request = incomingReviewRequest.safeParse(raw)
      return request.success && request.data.type === 'mode'
        ? { kind: 'mode', mode: 'manual', warning: startupWarning }
        : unavailable
    })
  }
}

const startupWarning =
  'Хранилище не подтвердило готовность. Автоматическая передача входящих остановлена.'
function install(store: Store, runtime: OrcaRuntimeService) {
  const db = runtime.pulseIntake().reviews
  const policy = incomingPolicy(() => store.getSettings(), undefined, db)
  const host = { runtime, store }
  let failed = false
  bindIncomingHold({
    active: () => failed || policy.mode() === 'manual',
    held: db.held,
    item: db.item
  })
  const initialize = () => {
    failed = true
    try {
      db.initialize()
      failed = false
    } catch {
      /* Keep both the screen and the local review barrier available. */
    }
  }
  db.recoverUnsubmitted()
  if (policy.mode() === 'manual') {
    initialize()
  }
  let epoch = 0
  const commands = incomingCommands({
    inspect: (id) =>
      prepareIncoming(host, id, analyzeIncoming, (input) =>
        input.source === 'slack' ? refreshIncomingSlack(runtime, input) : refreshPinnedSource(input)
      ),
    check: ({ scope, input }, route) =>
      scope ? checkedAddress(host, input, scope, route) : Promise.resolve(null),
    verify: async ({ input, review, verified }) => {
      if (
        verified &&
        (!verified.current() ||
          verified.quote?.original !== review.original ||
          (input.waiting && (verified.quote?.question?.text ?? null) !== review.question))
      ) {
        return { ok: false, reason: 'Изменились сообщение или вопрос. Обновите карточку.' }
      }
      const result =
        verified ??
        (await verifyIncomingSource({
          provider: input.source,
          waiting: input.waiting,
          intake: input.intake,
          link: input.raw ?? '',
          original: input.original,
          author: input.author,
          question:
            input.answer?.asked ||
            input.origin.sourceQuestionTs ||
            input.waiting?.sentMessageId ||
            input.waiting?.questionLink
              ? review.question
              : null,
          ...input.origin
        }))
      if (result.ok && input.source === 'gitlab') {
        const ref = hqMrMentions(input.link ?? '').refs[0]
        const git = result.gitlab
        if (
          !ref ||
          !git ||
          git.host !== ref.host ||
          git.repo !== ref.projectPath ||
          git.iid !== ref.iid ||
          git.projectId !== input.origin.sourceProjectId ||
          (input.intake && `note:${git.noteId}` !== input.intake.ts)
        ) {
          return { ok: false, reason: 'Проект или комментарий GitLab изменился.' }
        }
      }
      return result
    },
    ...incomingDelivery(host),
    now: Date.now
  })
  ipcMain.handle(
    'pulseBell:incomingReview',
    async (event, raw: unknown): Promise<IncomingReviewResult> => {
      try {
        const generation = epoch
        const frame = event.senderFrame
        const trusted = () =>
          generation === epoch && isPrimaryReviewFrame(event) && frame === event.sender.mainFrame
        if (!trusted()) {
          return denied
        }
        const parsed = incomingReviewRequest.safeParse(raw)
        if (!parsed.success) {
          return denied
        }
        const request = parsed.data
        if (request.type === 'setMode') {
          if (failed || policy.mode() === 'manual') {
            initialize()
          }
          if (failed || !policy.set(request.mode)) {
            return denied
          }
          epoch++
          commands.clear()
          if (request.mode === 'manual') {
            initialize()
          }
        }
        if (request.type === 'mode' || request.type === 'setMode') {
          if (failed) {
            return { kind: 'mode', mode: 'manual', warning: startupWarning }
          }
          try {
            return {
              kind: 'mode',
              mode: policy.mode(),
              stats: db.stats(),
              warning: policy.warning()
            }
          } catch {
            failed = true
            return { kind: 'mode', mode: 'manual', warning: startupWarning }
          }
        }
        if (failed && request.type !== 'inspect' && request.type !== 'status') {
          return unavailable
        }
        return await commands.run(request, event.sender.id, trusted)
      } catch {
        return unavailable
      }
    }
  )
}
