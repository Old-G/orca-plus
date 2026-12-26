import { holdIntake } from './hq-incoming-hold'
// Custom build (hq-mr-comments, T14 of plan 2026-11-14): a person's plain comment on one of the owner's
// open MRs reaches the request ledger — GitLab puts it in his To-Do list only when it names him, so a
// reviewer's «move this to config» was seen nowhere. The MR's conversation goes with the chat working
// on its branch, and a ClickUp task named in the MR title (DEV-…) goes with that chat too when nobody
// holds it yet, so the card's «Send to chat» has its chat picked. Nothing reaches a chat by itself —
// except in the mechanical feed (hq-feed-mechanical, 02.12): there a comment skips the ledger and goes
// straight to the chat on the MR's branch; with no such chat, nothing happens.
/* eslint-disable max-lines -- Why: the file was past the limit before owner 10.12's «Where to?» branch; split the chat lookup out when it next grows */
import { hqReaderInterval } from './hq-reader-interval'
import type { HqMrChatDeps } from './hq-mr-chat'
import { hqPlaceKey, type HqLedgerResult, type HqLedgerSignal } from '../../shared/hq-ledger'
import { hqMrProjectOfRepo } from '../../shared/hq-mr-watch'
import { hqGitLabIsBot } from './hq-gitlab-todo-reader'
import { createDebouncedSingleFlight } from '../orca-plus/debounced-single-flight'
import { claudeBackgroundAllows } from '../claude-limit-guard/claude-background-gate'
import { hqReaderPass, hqReadRetry, type HqReaderHealth } from './hq-reader-outage'
import { hqGitLabNames, isHqGitLabHubStep } from './hq-gitlab-hub-step'

/** The `reader` of the ledger messages this reader writes. */
export const HQ_GITLAB_MR_NOTES_READER = 'gitlab-mr-notes'

export const HQ_GITLAB_MR_NOTES_POLL_MS = 2 * 60_000
const FIRST_POLL_MS = 75_000
/** Why a day: on start the comments of the last day; older ones were for a session that is gone. */
const FIRST_LOOK_MS = 24 * 60 * 60_000
/** Why: GitLab's `updated_at` and a note's own time can trail a pass by a minute or two. */
const OVERLAP_MS = 10 * 60_000
const TEXT_MAX = 2_000
const TITLE_MAX = 100
/** Why: the newest notes of one MR in one call; a review rarely leaves more between two passes. */
const NOTES_PER_MR = 50
const TASK_ID = /\b([A-Z][A-Z0-9]{1,9}-\d{2,})\b/g

/** One of the owner's open MRs, read down to what the reader needs. */
export type HqGitLabOpenMr = {
  projectId: number
  iid: number
  title: string
  url: string
  /** `group/repo`. */
  repo: string
  sourceBranch: string | null
  updatedAt: number
}

/** One comment on an MR, read down to what the ledger needs. */
export type HqGitLabMrNote = {
  id: string
  body: string
  /** GitLab's own lines («added 1 commit», «approved this merge request»). */
  system: boolean
  authorName: string | null
  authorUsername: string | null
  authorId?: string
  updatedAt?: string
  createdAt: number
  /** For a comment on a line of the diff: «src/a.ts:42». */
  place: string | null
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, key) : null
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function time(value: unknown): number {
  const at = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(at) ? at : 0
}

/** GitLab's MR list as the reader's rows; anything that is not an MR is left out. */
export function parseHqGitLabOpenMrs(rows: unknown): HqGitLabOpenMr[] {
  if (!Array.isArray(rows)) {
    throw new Error('GitLab did not answer with a list of merge requests')
  }
  return rows.flatMap((row) => {
    const url = str(field(row, 'web_url'))
    const key = url ? hqPlaceKey(url) : null
    const projectId = Number(field(row, 'project_id'))
    const iid = Number(field(row, 'iid'))
    if (
      !url ||
      !key?.startsWith('gitlab:') ||
      !Number.isFinite(projectId) ||
      !Number.isFinite(iid)
    ) {
      return []
    }
    return [
      {
        projectId,
        iid,
        title: str(field(row, 'title')) ?? '',
        url,
        repo: key.slice('gitlab:'.length).replace(/![0-9]+$/, ''),
        sourceBranch: str(field(row, 'source_branch')),
        updatedAt: time(field(row, 'updated_at'))
      }
    ]
  })
}

/** GitLab's notes of one MR as the reader's rows. */
export function parseHqGitLabMrNotes(rows: unknown): HqGitLabMrNote[] {
  if (!Array.isArray(rows)) {
    throw new Error('GitLab did not answer with a list of comments')
  }
  return rows.flatMap((row) => {
    const id = field(row, 'id')
    if (typeof id !== 'number' && typeof id !== 'string') {
      return []
    }
    const author = field(row, 'author')
    const position = field(row, 'position')
    const path = str(field(position, 'new_path')) ?? str(field(position, 'old_path'))
    const line = field(position, 'new_line') ?? field(position, 'old_line')
    return [
      {
        id: String(id),
        body: str(field(row, 'body')) ?? '',
        system: field(row, 'system') === true,
        authorName: str(field(author, 'name')),
        authorUsername: str(field(author, 'username')),
        authorId: field(author, 'id') ? String(field(author, 'id')) : undefined,
        updatedAt: str(field(row, 'updated_at')) ?? undefined,
        createdAt: time(field(row, 'created_at')),
        place: path ? (typeof line === 'number' ? `${path}:${String(line)}` : path) : null
      }
    ]
  })
}

/** The task ids an MR title names («DEV-18990: …»), as ClickUp's custom ids. */
export function hqMrTitleTasks(title: string): string[] {
  return [...new Set([...title.matchAll(TASK_ID)].map((match) => match[1]))]
}

export type HqGitLabMrNoteContext = {
  /** The owner's GitLab username — his agents write under it too. */
  owner: string
  /** Lower-case usernames HQ's config names as bots. */
  bots: ReadonlySet<string>
  project: string | null
  /** Custom build (hq-feed-mechanical): keep a comment that names the owner — no To-Do reader brings it. */
  keepMentions?: boolean
}

/**
 * The ledger signal of one comment; null for GitLab's own lines, the owner's account (him or his
 * chats), bots (by account or, owner 18.12, by the review bot's marks in the text), and a comment
 * that names the owner — his To-Do list brings that one already.
 */
export function hqLedgerSignalOfMrNote(
  mr: HqGitLabOpenMr,
  note: HqGitLabMrNote,
  ctx: HqGitLabMrNoteContext
): HqLedgerSignal | null {
  const body = note.body.trim()
  const username = note.authorUsername?.toLowerCase() ?? null
  if (
    note.system ||
    !body ||
    username === ctx.owner.toLowerCase() ||
    hqGitLabIsBot(note.authorUsername, ctx.bots, body) ||
    (!ctx.keepMentions && hqGitLabNames(body, ctx.owner))
  ) {
    return null
  }
  const key = hqPlaceKey(mr.url)
  if (!key) {
    return null
  }
  const said = body.length > TEXT_MAX ? `${body.slice(0, TEXT_MAX - 1)}…` : body
  const title = `Comment: ${mr.title || mr.url}`.replace(/\s+/g, ' ').trim()
  return {
    key,
    ts: `note:${note.id}`,
    at: note.createdAt,
    author: note.authorName ?? note.authorUsername,
    authorId: note.authorUsername,
    fromOwner: false,
    text: note.place ? `${note.place}: ${said}` : said,
    link: `${mr.url}#note_${note.id}`,
    reader: HQ_GITLAB_MR_NOTES_READER,
    // Why his move: a person turning to his own open MR is his move, as a reviewer's to-do is (С7).
    forOwner: true,
    project: ctx.project,
    title: title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title
  }
}

export type HqGitLabMrNotesDeps = {
  enabled: () => boolean
  /** The owner's open MRs in the groups HQ follows, as GitLab's JSON. */
  listOpenMrs: (owner: string) => Promise<unknown>
  /** The newest comments of one MR, as GitLab's JSON. */
  listNotes: (projectId: number, iid: number, perPage: number, page: number) => Promise<unknown>
  owner: () => Promise<string>
  bots: () => Promise<string[]>
  projects: () => Promise<string[]>
  ingest: (signal: HqLedgerSignal) => HqLedgerResult
  chatOfBranch?: HqMrChatDeps['chatOfBranch']
  /** Custom build (Codex 02.12): every chat of the branch; with more than one, none is the MR's for sure. */
  chatsOfBranch?: (project: string, branch: string) => Promise<string[]>
  /** Gives a conversation its chat only when it has none: the MR's own, a ClickUp task its title names. */
  setChatIfNone?: (key: string, sessionId: string) => void
  /** The places of this reader's conversations that still show. */
  listComplete?: () => boolean
  openKeys?: () => string[]
  /** Its MR is no longer open (merged or closed): the conversation is done. */
  close?: (key: string) => void
  /** Custom build (hq-feed-mechanical): comments go to the MR's chat (`forward`), not the ledger. */
  mechanical?: () => boolean
  pendingNotes?: (mr: HqGitLabOpenMr) => string[]
  readPendingNote?: (mr: HqGitLabOpenMr, noteId: string) => Promise<unknown>
  review?: (mr: HqGitLabOpenMr, note: HqGitLabMrNote, signal: HqLedgerSignal) => void
  forward?: (
    chat: string,
    mr: HqGitLabOpenMr,
    note: HqGitLabMrNote,
    signal: HqLedgerSignal
  ) => Promise<unknown>
  /** Owner 10.12: a comment for the owner whose MR has no chat — a «Where to?» card. */
  askNoChat?: (mr: HqGitLabOpenMr, note: HqGitLabMrNote, signal: HqLedgerSignal) => Promise<unknown>
  /** Owner 23.12: a hub journal step no chat has — no card, only the router log's line. */
  skipStep?: (mr: HqGitLabOpenMr, note: HqGitLabMrNote) => void
  /** Closes the cards journal steps got before that rule. */
  closeStepCards?: (owner: string) => void
  /** Codex 02.12: a comment already went to a chat — skipped before the fresh chat lookup. */
  wasForwarded?: (noteId: HqGitLabMrNote['id']) => boolean
  /** One MR's comments could not be read; the others went on. */
  warn?: (message: string, detail: string) => void
  now: () => number
}

export type HqGitLabMrNotesState = {
  /** When the last pass began; 0 before the first. */
  cursor: number
  /** The chat of an MR's branch, with when it was looked up. */
  chats?: Map<string, { chat: string | null; at: number }>
  /** An MR whose comments could not be read, with the time its unread comments start from. */
  retry?: Map<string, number>
  pages?: Map<string, number>
  noteRetries?: Map<string, Set<string>>
}

/** Owner 10.12: how fresh an MR comment without a chat must be for a «Where to?» card. */
export const ASK_FRESH_MS = 12 * 60 * 60_000

/** Why half an hour: finding a branch's chat lists every worktree; a chat rarely changes sooner. */
const CHAT_KEEP_MS = 30 * 60_000

/** One pass: the comments on the owner's MRs updated since the last pass into the ledger. */
export async function runHqGitLabMrNotes(
  deps: HqGitLabMrNotesDeps,
  state: HqGitLabMrNotesState
): Promise<HqGitLabMrNotesState> {
  const now = deps.now()
  const since = state.cursor > 0 ? state.cursor - OVERLAP_MS : now - FIRST_LOOK_MS
  const owner = await deps.owner()
  const [rows, bots, projects] = await Promise.all([
    deps.listOpenMrs(owner),
    deps.bots(),
    deps.projects().catch(() => [])
  ])
  const botSet = new Set(bots.map((name) => name.toLowerCase()))
  try {
    deps.closeStepCards?.(owner)
  } catch (error) {
    deps.warn?.('Hub journal cards not closed', String(error))
  }
  const review = (mr: HqGitLabOpenMr, note: HqGitLabMrNote, signal: HqLedgerSignal): void => {
    if (deps.wasForwarded?.(note.id)) {
      return
    }
    if (isHqGitLabHubStep(note.body, owner)) {
      deps.skipStep?.(mr, note)
    } else {
      deps.review?.(mr, note, signal)
    }
  }
  const mechanical = deps.mechanical?.() === true
  const chats = state.chats ?? new Map<string, { chat: string | null; at: number }>()
  const branchChats = async (project: string, branch: string): Promise<string[]> => {
    if (deps.chatsOfBranch) {
      return deps.chatsOfBranch(project, branch)
    }
    const chat = await deps.chatOfBranch?.(project, branch)
    return chat ? [chat] : []
  }
  const chatOf = async (
    project: string,
    branch: string,
    fresh: boolean
  ): Promise<string | null> => {
    const cacheKey = `${project}\u0000${branch}`
    const known = chats.get(cacheKey)
    // Why fresh before a forward (Codex 02.12): a chat may have started on the branch since the cache.
    if (!fresh && known && now - known.at < CHAT_KEEP_MS) {
      return known.chat
    }
    const found = await branchChats(project, branch).catch(() => {
      lookupFailed = true
      return []
    })
    // Why only one (Codex 02.12): two chats in one worktree — the newest need not be the one that made the
    // MR; a comment sent there would tell the wrong chat it may edit the MR.
    const chat = found.length === 1 ? found[0] : null
    // Why: a lookup that failed is asked again next pass, not taken as «no chat» for half an hour.
    if (!lookupFailed) {
      chats.set(cacheKey, { chat, at: now })
    }
    return chat
  }
  let lookupFailed = false
  const failed: string[] = []
  const retry = new Map<string, number>()
  const pages = new Map<string, number>()
  const noteRetries = new Map(state.noteRetries)
  const open = new Set<string>()
  const mrs = parseHqGitLabOpenMrs(rows)
  const complete =
    Array.isArray(rows) && rows.length === mrs.length && (deps.listComplete?.() ?? true)
  const seen = new Set<string>()
  for (const mr of mrs) {
    const identity = `${mr.projectId}:${mr.iid}`
    if (seen.has(identity)) {
      continue
    }
    seen.add(identity)
    const project = hqMrProjectOfRepo(mr.repo, projects)
    const mrKey = hqPlaceKey(mr.url)
    if (mrKey) {
      open.add(mrKey)
    }
    // Why: an MR that failed keeps its own start, so the pass cursor moving on skips none of its comments.
    const owed = mrKey ? state.retry?.get(mrKey) : undefined
    const from = owed === undefined ? since : Math.min(owed, since)
    const notes = new Map<string, HqGitLabMrNote>()
    const pending = new Set<string>()
    let page = 1
    try {
      const scan = owed !== undefined || mr.updatedAt >= from
      if (scan) {
        for (let i = 0; i < 3; i++) {
          const raw = await deps.listNotes(mr.projectId, mr.iid, NOTES_PER_MR, page)
          const batch = parseHqGitLabMrNotes(raw)
          for (const note of batch) {
            notes.set(note.id, note)
          }
          if (
            !Array.isArray(raw) ||
            raw.length < NOTES_PER_MR ||
            batch.some((note) => note.createdAt > 0 && note.createdAt < from)
          ) {
            break
          }
          page = page === 1 && mrKey ? Math.max(2, state.pages?.get(mrKey) ?? 2) : page + 1
          if (i === 2 && mrKey) {
            pages.set(mrKey, page)
            retry.set(mrKey, from)
          }
        }
      }
      // A failed lookup of a held edit must survive the unrelated creation cursor.
      const retryIds = state.noteRetries?.get(identity)
      if (scan || retryIds?.size) {
        const failedIds = new Set<string>()
        for (const id of new Set(deps.pendingNotes?.(mr))) {
          if (
            (!scan && !retryIds?.has(id)) ||
            !/^[1-9]\d*$/.test(id) ||
            !holdIntake({ channel: 'gitlab', ts: `note:${id}` })
          ) {
            continue
          }
          pending.add(id)
          if (!notes.has(id) && deps.readPendingNote) {
            const raw = await deps.readPendingNote(mr, id).catch(() => null)
            if (!raw) {
              failedIds.add(id)
              continue
            }
            if (
              field(raw, 'project_id') !== mr.projectId ||
              field(raw, 'noteable_iid') !== mr.iid ||
              field(raw, 'noteable_type') !== 'MergeRequest'
            ) {
              continue
            }
            const [note] = parseHqGitLabMrNotes([raw])
            if (note?.id === id) {
              notes.set(id, note)
            }
          }
        }
        if (failedIds.size) {
          noteRetries.set(identity, failedIds)
        } else {
          noteRetries.delete(identity)
        }
      }
    } catch (error) {
      // Why: one MR GitLab will not show (moved, access lost) must not stop the others' comments.
      failed.push(
        `${mr.repo}!${String(mr.iid)}: ${error instanceof Error ? error.message : String(error)}`
      )
      if (mrKey) {
        retry.set(mrKey, from)
        pages.set(mrKey, page)
      }
    }
    const toForward: { note: HqGitLabMrNote; signal: HqLedgerSignal }[] = []
    // Why oldest first: the ledger's state follows the newest message it was given.
    for (const note of [...notes.values()].toSorted((a, b) => a.createdAt - b.createdAt)) {
      if (
        note.createdAt < from &&
        !(
          note.updatedAt &&
          time(note.updatedAt) >= note.createdAt &&
          holdIntake({ channel: 'gitlab', ts: `note:${note.id}` }) &&
          pending.has(note.id)
        )
      ) {
        continue
      }
      const signal = hqLedgerSignalOfMrNote(mr, note, {
        owner,
        bots: botSet,
        project,
        keepMentions: mechanical || holdIntake({ channel: 'gitlab', ts: `note:${note.id}` })
      })
      const held = holdIntake({ channel: 'gitlab', ts: `note:${note.id}` })
      if (signal && (pending.has(note.id) || held)) {
        if (held) {
          review(mr, note, signal)
        }
      } else if (signal && mechanical) {
        // Why here (Codex 02.12): the polling overlap brings back comments already sent; each would
        // otherwise force a fresh listing of every worktree.
        if (!deps.wasForwarded?.(note.id)) {
          toForward.push({ note, signal })
        }
      } else if (signal && isHqGitLabHubStep(note.body, owner)) {
        deps.skipStep?.(mr, note)
      } else if (signal) {
        deps.ingest(signal)
      }
    }
    lookupFailed = false
    const chat =
      project && mr.sourceBranch
        ? await chatOf(project, mr.sourceBranch, toForward.length > 0)
        : null
    for (const { note, signal } of toForward) {
      // Why caught: one comment a chat could not take must not stop the MRs after it.
      if (holdIntake({ channel: 'gitlab', ts: `note:${note.id}` })) {
        review(mr, note, signal)
      } else if (chat) {
        const passed = await deps.forward?.(chat, mr, note, signal).catch((error: unknown) => {
          deps.warn?.('MR comment not forwarded', String(error))
          return false
        })
        if (passed === false && holdIntake({ channel: 'gitlab', ts: `note:${note.id}` })) {
          review(mr, note, signal)
        } else if (passed === false && mrKey && now - note.createdAt <= ASK_FRESH_MS) {
          retry.set(mrKey, from)
        }
      } else if (isHqGitLabHubStep(note.body, owner)) {
        // Why: a lookup that failed is not «no chat»; the entry may still have one to go to.
        if (lookupFailed && mrKey && now - note.createdAt <= ASK_FRESH_MS) {
          retry.set(mrKey, from)
        } else {
          deps.skipStep?.(mr, note)
        }
      } else if (now - note.createdAt <= ASK_FRESH_MS) {
        // Owner 10.12: no chat has the branch — the owner picks one; only fresh comments, so a first
        // look back does not raise a pile of old ones.
        const raised = await deps.askNoChat?.(mr, note, signal).catch((error: unknown) => {
          deps.warn?.('MR comment card not raised', String(error))
          return false
        })
        if (raised === false && mrKey) {
          retry.set(mrKey, from)
        }
      }
    }
    const key = hqPlaceKey(mr.url)
    if (!project || !mr.sourceBranch || !chat || !key) {
      continue
    }
    // Why only when none holds it: the chat the owner picked, or one that wrote there, stays; an MR
    // whose chat started after its comment still gets one on a later pass.
    deps.setChatIfNone?.(key, chat)
    for (const task of hqMrTitleTasks(mr.title)) {
      deps.setChatIfNone?.(`clickup:${task}`, chat)
    }
  }
  // Why: a merged or closed MR leaves the open list; its comment card has nothing left to act on.
  // The list is whole here — a failed read of it threw above.
  if (!complete) {
    for (const [key, at] of state.retry ?? []) {
      if (!open.has(key)) {
        retry.set(key, at)
      }
    }
  }
  if (complete && deps.close) {
    for (const key of deps.openKeys?.() ?? []) {
      if (!open.has(key)) {
        deps.close(key)
      }
    }
  }
  if (failed.length > 0) {
    deps.warn?.(`GitLab MR comments not read for ${String(failed.length)} MR(s)`, failed.join('\n'))
  }
  for (const [cacheKey, entry] of chats) {
    if (now - entry.at >= CHAT_KEEP_MS) {
      chats.delete(cacheKey)
    }
  }
  if (complete) {
    for (const identity of noteRetries.keys()) {
      if (!seen.has(identity)) {
        noteRetries.delete(identity)
      }
    }
  }
  return { cursor: complete ? now : state.cursor, chats, retry, pages, noteRetries }
}

export function startHqGitLabMrNotes(
  deps: HqGitLabMrNotesDeps,
  health: HqReaderHealth
): { stop: () => void } {
  let state: HqGitLabMrNotesState = { cursor: 0 }
  let stopped = false
  const flight = createDebouncedSingleFlight(
    async () => {
      if (deps.enabled() && claudeBackgroundAllows('GitLab MR notes')) {
        const retry = hqReadRetry(() => !stopped)
        await hqReaderPass(
          health,
          async () => {
            state = await runHqGitLabMrNotes(
              {
                ...deps,
                owner: retry(deps.owner),
                listOpenMrs: retry(deps.listOpenMrs),
                listNotes: retry(deps.listNotes),
                ...(deps.readPendingNote ? { readPendingNote: retry(deps.readPendingNote) } : {})
              },
              state
            )
          },
          () => stopped
        )
      }
    },
    health.failed,
    FIRST_POLL_MS
  )
  const stopInterval = hqReaderInterval(() => void flight.runNow(), HQ_GITLAB_MR_NOTES_POLL_MS)
  flight.schedule()
  return {
    stop: () => {
      stopped = true
      stopInterval()
      flight.dispose()
    }
  }
}
