// Custom build (hq-closed-loop): `orca hq job` — a background job (launchd script, automation, the
// ship) tells HQ+ what it found, what it needs the owner to decide and what it did by itself.
import { defineMethod } from '../core'
import { assertOwnerCaller } from '../callers/rpc-caller-owner'
import { HqJobParams, HqJobReplyParams } from '../../../../shared/rpc-contract/hq-journal-params'
import { getHqJournalService } from '../../../hq-journal/hq-journal-service'
import { hqPlaceOf } from '../../../hq-journal/hq-journal-rooms'
import { getHqOwnerWords } from '../../../hq-journal/hq-owner-words-registry'
import { hqJobAddress, hqJobRow } from '../../../hq-journal/hq-journal-jobs'
import { HQ_JOURNAL_ALL_ROOMS } from '../../../../shared/hq-journal'

export const HQ_JOB_METHODS = [
  defineMethod({
    name: 'hq.job',
    callers: { phone: 'refused', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqJobParams,
    handler: async (params, { runtime }) => {
      const service = getHqJournalService()
      if (!service) {
        throw new Error('The HQ+ journal is not available on this host.')
      }
      // Why: a job of no project (the Slack scout, a rollup) is everyone's; HQ+ shows it in All.
      const place = params.project
        ? hqPlaceOf(await service.sources(), { project: params.project })
        : { room: HQ_JOURNAL_ALL_ROOMS, project: null, firm: false }
      const row = hqJobRow(params, place, Date.now())
      const recorded = runtime.pulseRecordJournal([row])
      return { address: hqJobAddress(params.job), needs: row.needs, room: row.workspace, recorded }
    }
  }),
  defineMethod({
    name: 'hq.jobReply',
    callers: { phone: 'paired-desktop', teammate: 'refused' },

    permission: 'workspace',
    share: 'not-shared',
    params: HqJobReplyParams,
    handler: async (params, context) => {
      // Why: an answer is the owner's; only his own window or paired phone gives it, never the CLI or a chat.
      const { phone, holds } = assertOwnerCaller(
        context,
        "Only the owner answers a job's card, from HQ+ on the Mac or the phone."
      )
      // Why: a phone's Approve goes through its own confirmed review.
      if (params.outcome && context.caller?.kind !== 'desktop') {
        throw new Error('Approve or reject this request in Orca on the desktop.')
      }
      const words = getHqOwnerWords()
      if (!words) {
        throw new Error('HQ+ is still starting; nothing was sent. Try again in a moment.')
      }
      if (!holds()) {
        throw new Error('This phone is no longer paired with the Mac. Nothing was sent.')
      }
      if (!phone) {
        return words.answer(params)
      }
      // Why not to the end: a busy chat may take the words an hour later; until then they show on the card.
      return new Promise<unknown>((resolve, reject) => {
        const queued = () =>
          resolve({ address: null, recorded: { added: 0, settled: 0, moved: 0 } })
        words.answer({ ...params, phone, queued }).then(resolve, reject)
      })
    }
  })
]
