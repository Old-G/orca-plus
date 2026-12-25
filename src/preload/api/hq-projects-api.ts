import type { HqDesktopPress } from '../../shared/rpc-contract/hq-projects-params'
import type { HqChatRole } from '../../shared/hq-chat-role'
import type {
  HqProjectDiagramResult,
  HqProjectMapResult,
  HqProjectPagesResult,
  HqReviewsResult,
  HqWorktreeGitStates,
  HqWikiPageResult,
  HqWikiTreeResult
} from '../../shared/hq-project-pages'
import type { HqClientSettings } from '../../shared/hq-client-settings'
import type { HqTaskQuestionsResult } from '../../shared/hq-triage'
import type {
  HqVoiceIdeaResult,
  HqVoiceRewriteMode,
  HqVoiceRewriteResult,
  HqVoiceTaskResult
} from '../../shared/hq-voice-prompts'
import type { HqReadAloudSpeechResult } from '../../shared/hq-read-aloud'
import type { ChatAutoEffortStatus } from '../../shared/chat-auto-effort-status'
import type { HqReportsResult } from '../../shared/hq-reports'
import type { HqBoardWire } from '../../shared/hq-board-wire'
import type { HqChatWireItem } from '../../shared/hq-chat-wire'
import type {
  HqSlackScoutCreateResult,
  HqSlackScoutEdit,
  HqSlackScoutResult
} from '../../shared/hq-slack-scout'

export type HqProjectsApi = {
  startProjectLead?: (ref: {
    repoId: string
    parentSessionId?: string
    agent?: 'claude' | 'codex'
  }) => Promise<
    | { ok: true; sessionId: string; worktreeId: string; tabId?: string }
    | { ok: false; error: string }
  >
  list: () => Promise<HqProjectPagesResult>
  wikiTree: () => Promise<HqWikiTreeResult>
  wikiPage: (path: string) => Promise<HqWikiPageResult>
  /** Custom build (hq-mobile-messenger): the window's HQ chat list, kept by main for the phone. */
  publishChatList?: (items: HqChatWireItem[]) => Promise<void>
  /** Custom build (board-on-phone): the window's Board, kept by main for the phone. */
  publishBoard?: (board: HqBoardWire) => Promise<void>
  /** Custom build (hq-reports): the reports in HQ's report folders, newest first. */
  reports: () => Promise<HqReportsResult>
  map: () => Promise<HqProjectMapResult>
  projectDiagram: (repoId: string) => Promise<HqProjectDiagramResult>
  /** Cached for two minutes in main; `refresh` reads again. */
  reviews: (refresh?: boolean) => Promise<HqReviewsResult>
  /** Local absolute paths only; each read is cached for a minute in main. */
  gitState: (paths: string[]) => Promise<HqWorktreeGitStates>
  /** Custom build (hq-task-questions): Claude drafts questions to the task's author; nothing is sent. */
  draftTaskQuestions: (task: {
    identifier: string
    title: string
    description: string
  }) => Promise<HqTaskQuestionsResult>
  /** Custom build (hq-voice-prompts): a dictation rewritten by Claude; an idea filed in HQ/ideas. */
  voiceRewrite: (request: {
    mode: HqVoiceRewriteMode
    text: string
  }) => Promise<HqVoiceRewriteResult>
  saveIdea: (request: { text: string }) => Promise<HqVoiceIdeaResult>
  /** The ClickUp-mode text as a task where slack-scout/config.yaml says; only on the owner's press. */
  createVoiceTask: (request: { text: string }) => Promise<HqVoiceTaskResult>
  /** Custom build (hq-read-aloud): one piece of an answer in a natural voice, as mp3. */
  readAloudSpeech: (request: { text: string; voice: string }) => Promise<HqReadAloudSpeechResult>
  /** Custom build (hq-slack-scout): drafts the Slack scout wrote; Create makes the ClickUp task. */
  slackDrafts: () => Promise<HqSlackScoutResult>
  rejectSlackDraft: (ref: { id: string }) => Promise<HqSlackScoutCreateResult | { ok: true }>
  createSlackDraftTask: (draft: {
    id: string
    title: string
    description: string
  }) => Promise<HqSlackScoutCreateResult>
  /** Custom build (hq-slack-requests): «Just reply» and the owner's corrections. */
  answerSlackDraft: (ref: { id: string }) => Promise<HqSlackScoutCreateResult | { ok: true }>
  editSlackDraft: (
    edit: HqSlackScoutEdit & { id: string }
  ) => Promise<HqSlackScoutCreateResult | { ok: true }>
  /** Custom build (hq-clickup-requests): «Do» on a ClickUp comment, and the reply drafted then sent. */
  takeSlackDraft: (ref: { id: string }) => Promise<HqSlackScoutCreateResult | { ok: true }>
  /** Custom build (hq-done-journal): a skipped request back among the pending ones. */
  restoreSlackDraft: (ref: { id: string }) => Promise<{ ok: true } | { ok: false; error: string }>
  /** Custom build (hq-clickup-review): «Разобрать» — Claude looks into a ClickUp change in its
   *  project; absent where the host cannot start a chat. */
  startClickUpReview?: (ref: {
    id: string
  }) => Promise<{ ok: true; worktreeId: string; tabId?: string } | { ok: false; error: string }>
  /** Custom build (hq-plus-sessions): whether chat cleanup may close a chat — its last turn is in
   *  the HQ+ journal — noting the close; absent where the host keeps no journal. */
  mayCloseChat?: (ref: { sessionId: string }) => Promise<{ ok: true } | { ok: false; why: string }>
  /** Custom build (chat-kept-while-shown): the chat tabs this window shows now (panes and the right
   *  sidebar's Chat panel), so cleanup keeps them open; absent where the host runs no cleanup. */
  shownChats?: (tabIds: string[]) => Promise<void>
  /** Custom build (hq-lead-always-shown): the recorded role of each of these sessions that has one;
   *  absent where the host keeps no chat roles. */
  chatRoles?: (sessionIds: string[]) => Promise<Record<string, HqChatRole>>
  /** Custom build (hq-mobile): Do / Just reply a paired phone asked this window to run. */
  onRunRequest?: (
    listener: (request: { id: string; action: 'do' | 'answer' }) => void
  ) => () => void
  /** Custom build (hq-phone-press): a press the phone made, taken by this window before it runs.
   *  Resolves with why it did not go through, or null; `key` is the card's settle key. */
  onPress?: (
    listener: (request: { key: string; press: HqDesktopPress }) => Promise<string | null>
  ) => () => void
  /** The way before `onPress`: only a window newer than its installed app still hears it. */
  onRunBellAction?: (
    listener: (request: { itemId: string; actionId: string }) => void
  ) => () => void
  /** Web client only: hands the decisions to the Mac's window, which starts the HQ chat. */
  reportDecisionsOnDesktop?: (request: {
    path: string
    text: string
  }) => Promise<{ ok: true } | { ok: false; error: string }>
  /** The way before `onPress`, as `onRunBellAction`. */
  onRunReportDecisions?: (
    /** Why they did not reach a chat, or null once they did; the phone is told. */
    listener: (request: { path: string; text: string }) => Promise<string | null>
  ) => () => void
  /** Custom build (hq-plus-phone): a question HQ+ on the phone asks the Ask HQ chat here. */
  onAskHq?: (listener: (request: { text: string }) => void) => () => void
  /** Custom build (hq-plus-reports): `orca chat send` found the chat closed; bring it back here. */
  onReopenChat?: (
    listener: (request: { sessionId: string; worktreeId: string }) => void
  ) => () => void
  draftClickUpReply: (ref: {
    id: string
  }) => Promise<{ ok: true; text: string } | { ok: false; error: string }>
  sendClickUpReply: (reply: {
    id: string
    text: string
    draft?: string
  }) => Promise<{ ok: true } | { ok: false; error: string }>
  /** Custom build (chat-auto-effort), desktop only: the last effort picks, for Settings. */
  autoEffortKeyStatus?: () => Promise<ChatAutoEffortStatus>
  /** Paired web client only: HQ's settings, which live on the Mac. The desktop reads its own. */
  settings?: () => Promise<HqClientSettings>
}
