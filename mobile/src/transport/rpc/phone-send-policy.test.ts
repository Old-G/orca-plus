import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createOfflineRpcClient } from '../../test-support/offline-rpc-client'
import {
  PHONE_SENDS_REFUSED_OFFLINE,
  PHONE_SENDS_THAT_MAY_WAIT,
  SEND_OFFLINE,
  SEND_UNCONFIRMED,
  refusingOfflineSends,
  sendFailureText
} from './phone-send-policy'
import { markRpcDeliveryUnknown } from './rpc-delivery-ambiguity'

const SRC = join(import.meta.dirname, '../..')
const SHARED = join(SRC, '../../src/shared')
const CATALOG = join(SHARED, 'rpc-contract/rpc-params-catalog.generated.ts')

/** Reads change nothing on the computer, so they may wait for the link. A new method goes here or in the policy. */
const READS: Record<string, string> = {
  accounts: 'antigravityList hostSignInWait list subscribe',
  agentCliUpdate: 'check',
  agentSession: `accountUsage agents commands createSupport currentRequests history item modelCatalog
    options readVisual readVisualImage restartResumable rewindCheckpoint sendRecorded
    subscribe subscribeAvailability subscribeStatus`,
  agentSessionAttachment: 'read readTextChunk',
  aiVault: 'listSessions prepareSessionHandoffPrompt prepareSessionResume',
  artifacts: 'mobileAvailability mobileList',
  clientWrite: 'answer',
  automation: 'list runs show',
  'bots.access': 'list',
  bots: 'activity agentChoices chatTree chats list roster',
  'bots.avatar': 'read',
  'bots.chats': 'open own search',
  'bots.composio': 'app apps connections eventsStatus status',
  'bots.connect': 'wait',
  'bots.discord': 'people state',
  'bots.imessage': 'setup',
  'bots.lark': 'people',
  'bots.plugin': 'people',
  'bots.teams': 'people',
  'bots.telegram': 'people',
  'bots.github': 'state users',
  'bots.googleSetup': 'read',
  'bots.groups': 'list read turnRows',
  'bots.import': 'sources',
  'bots.items.owner': 'list show',
  'bots.linear': 'members state',
  'bots.memory': 'history',
  'bots.request': 'outcome',
  'bots.share': 'review status view',
  'bots.skillProjects': 'scan',
  'bots.slack': 'members state',
  'bots.tidyUp': 'get',
  'bots.tools': 'context details list problems signInStatus',
  'bots.tools.signIn': 'wait',
  'bots.upNext': 'unseen',
  browser: 'profileList screencast',
  'browser.screencast': 'unsubscribe',
  'connector.slackMirror': 'status',
  files: `browseServerDir list pathsExist read readChatImage readChunk readDir readPreview
    readTerminalArtifact readTerminalArtifactChunk readTerminalArtifactPreview
    resolveTerminalPath search searchPaths stat statTerminalArtifact`,
  folderWorkspace: 'list',
  git: `atRiskLocalFiles branchCompare branchDiff checkIgnored commitCompare commitDiff diff
    discoverCommitMessageModels history localBranches remoteCommitUrl status
    taskFolderMemberDiff taskFolderStatus upstreamStatus`,
  github: `countWorkItems listAssignableUsers listLabels listWorkItems listWorkItemsBatch prCheckDetails prChecks
    prComments prFileContents prForBranch repoIssueSource repoSlug workItem
    workItemByOwnerRepo workItemDetails`,
  'github.project': `listAccessible listAssignableUsersBySlug listIssueTypesBySlug listLabelsBySlug listViews
    resolveRef viewTable workItemDetailsBySlug`,
  gitlab: 'jobTrace listAssignableUsers listWorkItems todos workItemByPath workItemDetails',
  'google.client': 'export',
  'google.signIn': 'wait',
  google: 'status',
  host: 'platform',
  hostedReview: 'detectProvider forBranch getCreationEligibility',
  hq: 'feed liveChat ownerAsks projectLeadStates workStages',
  hqProjects: `chatList list people person pinnedCounts reports runsPage settings slackDrafts spaces
    wikiPage`,
  jira: 'getIssue issueComments listIssues searchIssues status',
  linear: 'getIssue issueComments listIssues listTeams searchIssues status teamStates',
  linkPreview: 'image',
  managedServer: 'status',
  markdown: 'readTab',
  mcpServers: 'details discover list previewPaste problems',
  'mcpServers.sessions': 'stale',
  'mcpServers.signIn': 'wait',
  'mobileRelay.hosts': 'list worktrees',
  mobileRelay: 'projectSections',
  'mobileWeb.bundle': 'brotliRange chunk localeCatalog manifest packStream range',
  nativeChat: 'readSession subscribe',
  notifications: 'getMissedSince subscribe',
  'orcaAccount.signIn': 'wait',
  orcaAccount: 'status',
  orchestration: `partyLocation sessionWorkers workerApprovalsSubscribe workerAutoClose workerDockRead
    workerDockSubscribe`,
  pairedServerAsks: 'list servers',
  pairing: 'getDirectEndpoints getEndpoints',
  preflight: 'check detectAgents detectRemoteAgents refreshAgents',
  project: 'list',
  projectGroup: 'list',
  projectHostSetup: 'list',
  pulse: 'feed listInbox snapshot',
  repo: 'baseRefDefault checkCloneTarget defaultCreateParent hooks list searchRefs sparsePresets',
  'runtime.clientEvents': 'subscribe',
  'session.tabs': 'list subscribe terminalShellChoices',
  settings: 'get getAgentLaunch getTerminalQuickCommands',
  'sharedBots.phone': 'list',
  sidebarInputs: 'read repoIcons',
  skills: 'discover',
  'speech.models': 'list',
  ssh: 'getState listTargetSummaries',
  stats: 'summary',
  status: 'get',
  terminal: 'agentStatus getAutoRestoreFit inspectProcess list read subscribe unsubscribe wait',
  threads: 'list',
  ui: 'get',
  updater: 'check getStatus restartImpact',
  webhooks: 'calls card list reveal sample secret',
  worktree: 'lineageList list listRetiredNames ps resolveMrBase resolvePrBase show'
}

/** Call sites that wait on purpose although their method refuses offline. */
const CALLS_THAT_WAIT: Record<string, string> = {
  'host-screen/workspace-actions/hand-to-bot-operations.ts':
    'puts a workspace back when its bot was never told',
  'hq-plus/board-read.ts': 'only looks at held messages; its type takes no decision',
  'session/native-chat/agent-session/mobile-structured-create-delivery.ts':
    'asks again with the same id whether a chat was made',
  'session/native-chat/transcript/bot-cards/use-mobile-bot-offer-answer.ts':
    'reopens a card whose answer never left',
  'source-control/review/review-notes/use-mobile-session-diff-comments.ts':
    'clears notes that were already delivered'
}

const reads = new Set(
  Object.entries(READS).flatMap(([prefix, names]) =>
    names.split(/\s+/).map((name) => `${prefix}.${name}`)
  )
)

type Source = { path: string; text: string }

function phoneSources(): Source[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.tsx?$/.test(path) && !/\.(test|generated)\.|test-support/.test(path))
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => !path.endsWith('phone-send-policy.ts'))
    .map((path) => ({ path, text: readFileSync(join(SRC, path), 'utf8') }))
}

/** Only the shared modules the phone imports: the whole folder is thousands of files. */
function importedShared(phone: Source[]): string[] {
  const names = new Set(
    phone.flatMap(({ text }) =>
      [...text.matchAll(/src\/shared\/([\w./-]+)'/g)].map((match) => match[1]!)
    )
  )
  return [...names]
    .map((name) => join(SHARED, `${name}.ts`))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path, 'utf8'))
}

/** Every host method the phone names, by literal or by a shared constant. */
function phoneMethods(phone: Source[]): string[] {
  const literal = /['"]([a-zA-Z][\w-]*(?:\.[\w-]+)+)['"]/g
  const known = new Set(
    [...readFileSync(CATALOG, 'utf8').matchAll(new RegExp(`${literal.source}\\s*:`, 'g'))].map(
      (match) => match[1]!
    )
  )
  const constants = new Map<string, string>()
  for (const text of [...importedShared(phone), ...phone.map((source) => source.text)]) {
    for (const match of text.matchAll(
      new RegExp(`const (\\w+)\\s*(?::[^=\\n]+)?=\\s*${literal.source}`, 'g')
    )) {
      if (known.has(match[2]!)) {
        constants.set(match[1]!, match[2]!)
      }
    }
  }
  // Methods grouped in one constant object, which may borrow from another: `METHODS.begin`.
  const groups = new Map<string, string>()
  for (const text of [...importedShared(phone), ...phone.map((source) => source.text)]) {
    for (const match of text.matchAll(/const ([A-Z][A-Z0-9_]+)\s*=\s*\{([^{}]*)\}/g)) {
      groups.set(match[1]!, match[2]!)
    }
  }
  const member = (group: string, key: string): string | undefined => {
    const value = groups.get(group)?.match(new RegExp(`\\b${key}:\\s*([^,\\s]+)`))?.[1]
    const [, from, borrowed] = value?.match(/^([A-Z][A-Z0-9_]+)\.(\w+)$/) ?? []
    return from && borrowed ? member(from, borrowed) : value?.replace(/['"]/g, '')
  }
  const used = new Set<string>()
  for (const { text } of phone) {
    for (const match of text.matchAll(literal)) {
      if (known.has(match[1]!)) {
        used.add(match[1]!)
      }
    }
    for (const [, name, key] of text.matchAll(/\bmethod: ([A-Z][A-Z0-9_]+)(?:\.(\w+))?/g)) {
      const method = key ? member(name!, key) : constants.get(name!)
      // An unread name must not pass as covered.
      used.add(method && known.has(method) ? method : `unresolved: ${name}.${key ?? ''}`)
    }
    for (const [name] of text.matchAll(/\b[A-Z][A-Z0-9_]{5,}\b/g)) {
      const method = constants.get(name)
      if (method) {
        used.add(method)
      }
    }
  }
  return [...used].sort()
}

describe('phone sends without a link', () => {
  beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => {}))

  it('every send of the phone refuses without a link or says why it may wait', async () => {
    const phone = phoneSources()
    const methods = phoneMethods(phone)
    expect(methods.length).toBeGreaterThan(500)

    const homes = (method: string): number =>
      [reads, PHONE_SENDS_REFUSED_OFFLINE, PHONE_SENDS_THAT_MAY_WAIT].filter((set) =>
        set.has(method)
      ).length
    expect(methods.filter((method) => homes(method) !== 1)).toEqual([])

    const { client, sent, reconnect } = createOfflineRpcClient()
    const outcomes = [...PHONE_SENDS_REFUSED_OFFLINE].map((method) =>
      client.sendRequest(method, {}).then(
        () => `${method}: sent`,
        (error: Error) => error.message
      )
    )
    reconnect()
    await new Promise((resolve) => setTimeout(resolve))
    expect(sent).toEqual([])
    expect(new Set(await Promise.all(outcomes))).toEqual(new Set([SEND_OFFLINE]))

    const waiting = phone
      .filter(({ text }) => /failWhenDisconnected: false/.test(text))
      .map(({ path }) => path)
    expect(waiting.sort()).toEqual(Object.keys(CALLS_THAT_WAIT).sort())
  }, 60_000)

  it('a chat message typed offline still leaves once the link is back', async () => {
    const { client, sent, reconnect } = createOfflineRpcClient()
    void client.sendRequest('agentSession.send', {}).catch(() => {})
    reconnect()
    await new Promise((resolve) => setTimeout(resolve))
    expect(sent.map(({ method }) => method)).toEqual(['agentSession.send'])
  })

  it('never calls a possibly delivered send unsent', async () => {
    const failing = (error: Error) =>
      refusingOfflineSends(() => Promise.reject(error))('worktree.create').catch(
        (caught: unknown) => caught
      )
    const lost = markRpcDeliveryUnknown(new Error('Connection interrupted'))
    expect(await failing(lost)).toBe(lost)
    expect(sendFailureText(lost)).toBe(SEND_UNCONFIRMED)
    expect(sendFailureText(await failing(new Error('Connection interrupted')))).toBe(SEND_OFFLINE)
  })
})
