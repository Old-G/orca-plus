// @orca-isolated-worker -- Why: a cached copy of this file does not mock again for the next test file.
import { structuredAgentSessionMessageSendMutation } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { vi } from 'vitest'
import type { IncomingReviewResult } from '../../shared/hq-incoming-review'

type Receiver = (event: unknown, raw: unknown) => Promise<IncomingReviewResult>
export const src = {
  receiver: null as Receiver | null,
  primary: { id: 1, mainFrame: {} },
  meta: { teamId: 'T000001', user: { id: 'U000001' } },
  location: {
    workspaceId: '',
    workspaceKind: 'git-worktree',
    executionHostId: 'local',
    wslDistro: null
  },
  fence: 'lease-1',
  text: 'Ready',
  edit: '',
  clickup: { viewer: { id: '100', username: 'Example' }, selectedWorkspaceId: '20' },
  question: 'Is it ready?',
  questionEdit: '',
  calls: [] as string[],
  packets: [] as string[],
  active: true,
  dispatch: 'accepted' as 'accepted' | 'queued' | 'unknown' | 'refused' | 'rejected' | 'returned',
  observed: '' as string,
  settled: '' as string,
  original: false,
  initialBody: '',
  receiptChanged: false,
  detachment: 'none' as 'none' | 'before' | 'during' | 'receipt',
  withdrawal: 'none' as 'none' | 'exact' | 'other' | 'journal',
  bodyMissing: false,
  lost: false,
  refusedAfterDisconnect: false,
  account: 'U000002'
}
vi.mock('electron', () => ({
  ipcMain: {
    handle: (_method: string, receiver: Receiver) => {
      src.receiver = receiver
    }
  }
}))
vi.mock('../window/app-window-registry', () => ({ mainWindowWebContents: () => src.primary }))
vi.mock('../ipc/ui', () => ({
  isFullTrustUIRendererMainFrame: (event: { sender: typeof src.primary; senderFrame: unknown }) =>
    event.senderFrame != null && event.senderFrame === event.sender.mainFrame
}))
vi.mock('./hq-incoming-policy', () => ({
  incomingPolicy: () => ({ mode: () => 'manual', warning: () => undefined })
}))
vi.mock('./hq-router-source', () => ({
  readHqRouterScope: async () => ({
    key: 'scope',
    room: 'room',
    projects: ['example'],
    repos: ['repo'],
    projectOfRepo: new Map([['repo', 'example']]),
    placeProject: 'example',
    watchedLead: null,
    dmHistory: false,
    currentSource: () => src.active
  })
}))
vi.mock('./hq-background-chat', () => ({
  launchHqBackgroundChat: () => {
    throw new Error('Unexpected launch')
  }
}))
vi.mock('./hq-router-unused-chat', () => ({}))
vi.mock('../slack/slack-reader-token-store', () => ({
  getSlackReaderMetadata: () => src.meta,
  hasSlackReaderToken: () => true
}))
vi.mock('../clickup/clickup-credential-store', () => ({
  getStoredClickUpMetadata: () => src.clickup,
  hasStoredClickUpCredential: () => true,
  loadStoredClickUpToken: () => 'fixture',
  setClickUpCredentialError: () => {}
}))
vi.mock('../clickup/clickup-request', () => ({
  ClickUpApiError: Error,
  isClickUpAuthError: () => false,
  clickUpRequest: async (_access: string, path: string) => {
    if (path === '/user') {
      return { user: src.clickup.viewer }
    }
    if (path === '/task/aa12?include_markdown_description=true') {
      return { id: 'aa12', name: 'Task', team_id: '20', date_updated: 1800000001000 }
    }
    if (path === '/task/aa12/comment') {
      return {
        comments: [
          { id: '1', date: 1799999999000, user: src.clickup.viewer, comment_text: src.question },
          {
            id: '3',
            date: 1800000001000,
            user: { id: '200', username: 'Reviewer' },
            comment_text: src.text
          }
        ]
      }
    }
    if (path === '/comment/1/reply') {
      return {
        comments: [
          {
            id: '2',
            date: 1800000001000,
            user: { id: '200', username: 'Reviewer' },
            comment_text: src.text
          }
        ]
      }
    }
    throw new Error('Unexpected address')
  }
}))
vi.mock('../slack/slack-reader', () => ({
  withSlackReader: (run: (token: string, owner: string) => unknown) =>
    run('fixture', src.meta.user.id)
}))
vi.mock('../slack/slack-request', () => ({
  asSlackRecord: (v: unknown) => v ?? {},
  slackRequest: async (_access: string, method: string) => {
    src.calls.push(method)
    if (method === 'auth.test') {
      return {
        team_id: src.meta.teamId,
        user_id: src.meta.user.id,
        url: 'https://example.slack.com/'
      }
    }
    if (method === 'users.info') {
      return { user: { id: src.account, is_bot: false } }
    }
    if (method === 'conversations.history') {
      return {
        messages: [
          {
            type: 'message',
            user: src.meta.user.id,
            ts: '1799999999.000000',
            text: src.question,
            ...(src.questionEdit
              ? { edited: { ts: src.questionEdit, user: src.meta.user.id } }
              : {})
          }
        ]
      }
    }
    if (method === 'conversations.replies') {
      return {
        messages: [
          {
            type: 'message',
            text: src.text,
            ...(src.edit ? { edited: { ts: src.edit, user: src.account } } : {}),
            user: src.account,
            ts: '1800000001.000000',
            thread_ts: '1799999999.000000'
          }
        ]
      }
    }
    throw new Error('Unexpected Slack call')
  }
}))

export function message(text: string) {
  return {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text }]
  }
}
export function commandProof(id: string, text: string) {
  return structuredAgentSessionMessageSendMutation({
    sessionId: 'chat',
    clientOperationId: id,
    expectedRuntimeFence: null,
    body: message(text),
    delivery: 'queue-if-active'
  }).envelope.payloadFingerprint
}
export function bodyProof(text: string) {
  return agentSessionSendBodyFingerprint('chat', {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  })
}
