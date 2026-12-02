// Custom build (hq-mr-comments, T14 of plan 2026-11-14): wires the MR comment reader to glab, HQ's
// config (`gitlab_groups`, `gitlab_bots`), its projects and the ledger.
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { HQ_MR_HOST } from '../../shared/hq-mr-watch'
import { parseHqScoutConfigValues } from '../../shared/hq-slack-scout'
import { listHqProjectPages } from '../hq-project-pages/hq-project-pages'
import { hqLedgerErrorReporter } from './hq-ledger-errors'
import { hqMrChatsOfBranch } from './hq-mr-chat'
import { HQ_GITLAB_MR_NOTES_READER, startHqGitLabMrNotes } from './hq-gitlab-mr-notes'
import { forwardHqMrNote, hqMrNoteDedupeKey } from './hq-reply-forward'
import {
  deliverToNativeChat,
  nativeChatCanTakeTurn
} from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { hqFeedMechanical } from '../../shared/hq-feed-mode'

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
  // Why: a full page may have more MRs behind it; their cards must not close as if merged.
  let listCut = false
  const configList = async (name: string): Promise<string[]> =>
    [...(parseHqScoutConfigValues(await readConfig()).get(name) ?? '').matchAll(/[\w./-]+/g)].map(
      (match) => match[0]
    )
  startHqGitLabMrNotes(
    {
      // Custom build (hq-feed-mechanical): no model reads here, so the mechanical feed keeps it on.
      enabled: () =>
        hqFeedMechanical(store.getSettings()) || store.getSettings().hqLedger !== 'off',
      mechanical: () => hqFeedMechanical(store.getSettings()),
      forward: (chat, mr, note, signal) =>
        forwardHqMrNote(
          {
            forwarded: (dedupeKey) => runtime.pulseListJournal({ dedupeKey, limit: 1 }).length > 0,
            deliver: (sessionId, prompt) => deliverToNativeChat(sessionId, prompt, 'hq-mr-notes'),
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
            project: signal.project ?? null
          }
        ),
      listOpenMrs: async (username) => {
        const lists = await Promise.all(
          (await configList('gitlab_groups')).map((group) =>
            glabJson(
              HQ_MR_HOST,
              `groups/${encodeURIComponent(group)}/merge_requests?state=opened&scope=all&author_username=${encodeURIComponent(username)}&per_page=100`
            )
          )
        )
        listCut = lists.some((list) => Array.isArray(list) && list.length >= 100)
        return lists.flatMap((list) => (Array.isArray(list) ? list : []))
      },
      listNotes: (projectId, iid, perPage) =>
        glabJson(
          HQ_MR_HOST,
          `projects/${String(projectId)}/merge_requests/${String(iid)}/notes?sort=desc&order_by=created_at&per_page=${String(perPage)}`
        ),
      owner: async () => {
        if (!owner) {
          const username = usernameOf(await glabJson(HQ_MR_HOST, 'user'))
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
      openKeys: () => (listCut ? [] : runtime.pulseListLedgerOpenKeys(HQ_GITLAB_MR_NOTES_READER)),
      close: (key) => void runtime.pulseCloseLedgerConversation(key),
      wasForwarded: (noteId) =>
        runtime.pulseListJournal({ dedupeKey: hqMrNoteDedupeKey(noteId), limit: 1 }).length > 0,
      chatsOfBranch: hqMrChatsOfBranch(store, runtime, nativeChatCanTakeTurn),
      setChatIfNone: (key, sessionId) => runtime.pulseSetConversationChatIfNone(key, sessionId),
      warn: (message, detail) => console.warn(`[hq-gitlab-mr-notes] ${message}\n${detail}`),
      now: Date.now
    },
    hqLedgerErrorReporter('hq-gitlab-mr-notes', 'GitLab MR comments not read', (rows) =>
      runtime.pulseRecordJournal(rows)
    )
  )
}
