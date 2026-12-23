import { hqRouterMayForward } from './hq-router-mode'
import { holdIntake, intakeKeys } from './hq-incoming-hold'
import { isIncomingReview } from '../../shared/hq-incoming-review'
import { HQ_INTAKE_KIND, readHqIntake } from '../../shared/hq-slack-intake'
import { originKey } from './hq-incoming-origin'
import { incomingGitLabAccount } from './hq-incoming-source-account'
import { reviewExternalSignal } from './hq-incoming-cards'
// Custom build (hq-mr-comments, T14 of plan 2026-11-14): wires the MR comment reader to glab, HQ's
// config (`gitlab_groups`, `gitlab_bots`), its projects and the ledger.
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { HQ_MR_HOST } from '../../shared/hq-mr-watch'
import type { HqLedgerSignal } from '../../shared/hq-ledger'
import { parseHqScoutConfigValues } from '../../shared/hq-slack-scout'
import { listHqProjectPages } from '../hq-project-pages/hq-project-pages'
import { hqLedgerErrorReporter } from './hq-ledger-errors'
import { hqMrChatsOfBranch } from './hq-mr-chat'
import {
  HQ_GITLAB_MR_NOTES_READER,
  hqMrTitleTasks,
  startHqGitLabMrNotes,
  type HqGitLabMrNote,
  type HqGitLabOpenMr
} from './hq-gitlab-mr-notes'
import { logHqRouterReader, withHqRouterReaderError } from './hq-router-reader-log'
import { hqExternalAskCard, hqExternalSentCard, type HqExternalSource } from './hq-external-card'
import {
  HQ_ASK_OUTCOME,
  hqExternalCards,
  hqMechanicalRoute,
  hqTaskChatRoute
} from './hq-external-card-deps'
import { forwardHqMrNote, hqMrNoteDedupeKey } from './hq-reply-forward'
import { deliverToNativeChat } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { hqFeedMechanical } from '../../shared/hq-feed-mode'
import { hqGlabRetry } from './hq-glab-transient'
import { INBOX_GONE_ACTION } from '../orca-plus/pulse/pulse-inbox'
import { hqGitLabStepCards } from './hq-gitlab-hub-step'

const STEP_SKIPPED = 'skip: a hub journal step, nothing asked of the owner'

function mrNoteSource(
  mr: HqGitLabOpenMr,
  note: HqGitLabMrNote,
  signal: HqLedgerSignal
): HqExternalSource {
  return {
    link: `${mr.url}#note_${note.id}`,
    author: signal.author ?? note.authorName ?? note.authorUsername ?? 'Someone',
    text: signal.text,
    label: `!${String(mr.iid)} ${mr.title}`.trim(),
    at: note.createdAt
  }
}

function usernameOf(user: unknown): string | null {
  const name = user && typeof user === 'object' ? Reflect.get(user, 'username') : null
  return typeof name === 'string' && name ? name : null
}

/** Custom build (hq-mr-comments, T14): people's plain comments on the owner's open MRs into the ledger. */
export function registerHqGitLabMrNotes(
  store: Store,
  runtime: OrcaRuntimeService,
  readConfig: () => Promise<string>,
  glabJson: (host: string, path: string) => Promise<unknown>
): void {
  let owner: string | null = null
  let account: string | undefined
  // Owner 10.12: MR comments the small model already turned down for a «Where to?» card.
  const judged = new Set<string>()
  // Why: a full page may have more MRs behind it; their cards must not close as if merged.
  let listCut = false
  const configList = async (name: string): Promise<string[]> =>
    [...(parseHqScoutConfigValues(await readConfig()).get(name) ?? '').matchAll(/[\w./-]+/g)].map(
      (match) => match[0]
    )
  const verifyReader = async () => {
    const viewer = await glabJson(HQ_MR_HOST, 'user')
    if (!account || incomingGitLabAccount(viewer) !== account || usernameOf(viewer) !== owner) {
      owner = null
      throw new Error('GitLab account changed during the review poll.')
    }
  }
  startHqGitLabMrNotes(
    {
      // Custom build (hq-feed-mechanical): no model reads here, so the mechanical feed keeps it on.
      enabled: () =>
        hqFeedMechanical(store.getSettings()) || store.getSettings().hqLedger !== 'off',
      mechanical: () => hqFeedMechanical(store.getSettings()),
      pendingNotes: (mr) => {
        const reviews = runtime.pulseIntake().reviews
        return runtime.pulseListInbox(false, { kind: HQ_INTAKE_KIND }).flatMap((item) => {
          if (!isIncomingReview(item)) {
            return []
          }
          const card = readHqIntake(item.refId)
          const id = card && /^note:([1-9]\d*)$/.exec(card.ts)?.[1]
          if (
            !card ||
            card.channel !== 'gitlab' ||
            !id ||
            card.permalink !== `${mr.url}#note_${id}` ||
            card.sourceAccount !== account ||
            reviews.prior(intakeKeys(card))
          ) {
            return []
          }
          const proof = reviews.origin(originKey(card.channel, card.ts))
          return proof?.sourceProjectId === mr.projectId &&
            proof.sourceAccount === account &&
            proof.sourceUpdatedAt &&
            Date.parse(proof.sourceUpdatedAt) < mr.updatedAt
            ? [id]
            : []
        })
      },
      readPendingNote: async (mr, id) => {
        const note = await glabJson(
          HQ_MR_HOST,
          `projects/${String(mr.projectId)}/merge_requests/${String(mr.iid)}/notes/${id}`
        )
        await verifyReader()
        return note
      },
      review: (mr, note, signal) => {
        reviewExternalSignal(
          runtime,
          { ...signal, text: note.body.trim() },
          {
            sourceAccount: account,
            sourceProjectId: mr.projectId,
            sourceAuthorId: note.authorId,
            sourceUpdatedAt: note.updatedAt
          },
          Date.now()
        )
      },
      forward: async (chat, mr, note, signal) => {
        const byHand = async () => {
          const cards = hqExternalCards()
          if (!cards) {
            return false
          }
          const session = runtime.pulseGetSession(chat)
          const source = { ...mrNoteSource(mr, note, signal), certain: true }
          const route = hqMechanicalRoute(
            {
              chat,
              title: runtime.pulseRouter().chatName(chat),
              project: session?.project ?? signal.project ?? null
            },
            'this chat works on the branch of the merge request'
          )
          const outcome = await hqExternalAskCard(cards, source, route, judged)
          logHqRouterReader('gitlab', source.link, HQ_ASK_OUTCOME[outcome])
          return true
        }
        if (!hqRouterMayForward(note.createdAt)) {
          return byHand()
        }
        const passed = await forwardHqMrNote(
          {
            forwarded: (dedupeKey) => runtime.pulseListJournal({ dedupeKey, limit: 1 }).length > 0,
            deliver: (sessionId, prompt, validate) =>
              deliverToNativeChat(sessionId, prompt, 'hq-mr-notes', undefined, validate),
            chatName: (sessionId) =>
              runtime.pulseGetSession(sessionId)?.address ?? sessionId.slice(0, 8),
            journal: (rows) => void runtime.pulseRecordJournal(rows),
            now: Date.now
          },
          chat,
          {
            noteId: note.id,
            mrTitle: mr.title,
            mrUrl: mr.url,
            link: signal.link ?? mr.url,
            author: signal.author ?? null,
            text: signal.text,
            at: note.createdAt,
            project: signal.project ?? null
          }
        ).catch((error: unknown) => {
          if (hqRouterMayForward(note.createdAt)) {
            throw error
          }
          return false
        })
        if (!passed && !hqRouterMayForward(note.createdAt)) {
          return byHand()
        }
        const cards = hqExternalCards()
        // Owner 10.12: «✓ went to <chat>» for the comment Orca+ passed.
        if (passed && cards) {
          await hqExternalSentCard(cards, mrNoteSource(mr, note, signal), chat, { via: 'forward' })
        }
        return passed
      },
      askNoChat: async (mr, note, signal) => {
        const source = mrNoteSource(mr, note, signal)
        const cards = hqExternalCards()
        if (!cards) {
          logHqRouterReader('gitlab', source.link, 'skip: router off')
          return
        }
        const outcome = await hqExternalAskCard(
          cards,
          source,
          hqTaskChatRoute(runtime, source.link, hqMrTitleTasks(mr.title)),
          judged
        )
        logHqRouterReader('gitlab', source.link, HQ_ASK_OUTCOME[outcome])
        return outcome !== 'check-failed'
      },
      skipStep: (mr, note) =>
        logHqRouterReader('gitlab', `${mr.url}#note_${note.id}`, STEP_SKIPPED),
      closeStepCards: (username) => {
        const cards = runtime.pulseListInbox(false, { kind: HQ_INTAKE_KIND })
        for (const card of hqGitLabStepCards(cards, username)) {
          runtime.pulseMarkInboxDone(card.id, INBOX_GONE_ACTION)
          logHqRouterReader('gitlab', card.link, 'card closed: a hub journal step')
        }
      },
      listOpenMrs: async (username) => {
        const groups = await configList('gitlab_groups')
        listCut = !groups.length
        const lists = await Promise.all(
          groups.map(async (group) => {
            const rows: unknown[] = []
            for (let page = 1; page <= 5; page++) {
              const list = await hqGlabRetry(() =>
                glabJson(
                  HQ_MR_HOST,
                  `groups/${encodeURIComponent(group)}/merge_requests?state=opened&scope=all&author_username=${encodeURIComponent(username)}&per_page=100&page=${page}`
                )
              )
              if (!Array.isArray(list)) {
                throw new Error('Incomplete GitLab merge request list.')
              }
              rows.push(...list)
              if (list.length < 100) {
                return rows
              }
            }
            listCut = true
            return rows
          })
        )
        return lists.flat()
      },
      listNotes: async (projectId, iid, perPage, page) => {
        const notes = await glabJson(
          HQ_MR_HOST,
          `projects/${String(projectId)}/merge_requests/${String(iid)}/notes?sort=desc&order_by=created_at&per_page=${String(perPage)}&page=${String(page)}`
        )
        if (
          Array.isArray(notes) &&
          notes.some(
            (note) =>
              note &&
              typeof note === 'object' &&
              holdIntake({ channel: 'gitlab', ts: `note:${String(Reflect.get(note, 'id'))}` })
          )
        ) {
          await verifyReader()
        }
        return notes
      },
      owner: async () => {
        if (!owner) {
          const viewer = await hqGlabRetry(() => glabJson(HQ_MR_HOST, 'user'))
          const username = usernameOf(viewer)
          account = incomingGitLabAccount(viewer)
          if (!username) {
            throw new Error('GitLab did not say whose merge requests these are')
          }
          owner = username
        }
        return owner
      },
      bots: () => configList('gitlab_bots'),
      projects: async () => {
        const hq = store.getSettings().hqPath
        return hq ? (await listHqProjectPages(hq)).map((page) => page.slug) : []
      },
      ingest: (signal) => runtime.pulseIngestLedger(signal),
      listComplete: () => !listCut,
      openKeys: () => runtime.pulseListLedgerOpenKeys(HQ_GITLAB_MR_NOTES_READER),
      close: (key) => void runtime.pulseCloseLedgerConversation(key),
      wasForwarded: (noteId) =>
        runtime.pulseListJournal({ dedupeKey: hqMrNoteDedupeKey(noteId), limit: 1 }).length > 0,
      chatsOfBranch: hqMrChatsOfBranch(store, runtime),
      setChatIfNone: (key, sessionId) => runtime.pulseSetConversationChatIfNone(key, sessionId),
      warn: (message, detail) => console.warn(`[hq-gitlab-mr-notes] ${message}\n${detail}`),
      now: Date.now
    },
    withHqRouterReaderError(
      'gitlab',
      'GitLab MR comments not read',
      hqLedgerErrorReporter('hq-gitlab-mr-notes', 'GitLab MR comments not read', (rows) =>
        runtime.pulseRecordJournal(rows)
      )
    )
  )
}
