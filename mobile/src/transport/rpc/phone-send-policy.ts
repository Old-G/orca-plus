import { isLogicalClientCutoverError } from '../connection/logical-client-cutover-error'
import { isLogicalClientSuspendedError } from '../connection/logical-client-suspended-error'
import { isRpcDeliveryUnknown } from './rpc-delivery-ambiguity'
import type { RpcClient } from './rpc-client-contract'
import type { UnvalidatedRpcRequestPort } from './unvalidated-rpc-request-port'

// The "Not connected:" prefix is how a refusal is recognised after the page bridge rebuilds the error.
export const SEND_OFFLINE = 'Not connected: nothing was sent. Try again once your computer is back.'
export const SEND_UNCONFIRMED =
  'The connection dropped before your computer answered. Check there before you try again.'

const methodsOf = (groups: Record<string, string>): string[] =>
  Object.entries(groups).flatMap(([prefix, names]) =>
    names
      .trim()
      .split(/\s+/)
      .map((name) => `${prefix}.${name}`)
  )

/** Writes the owner asks for now: without a link they refuse at once, so none leaves later unseen. */
export const PHONE_SENDS_REFUSED_OFFLINE: ReadonlySet<string> = new Set(
  methodsOf({
    accounts: `antigravitySelect consumeCodexResetCredit hostSignInStart selectClaude selectCodex
      selectCodexForTarget selectData`,
    agent: 'launch launchReplay',
    agentActivity: 'clear',
    agentCliUpdate: 'run',
    agentSession: `cancel cancelUsageLimitContinue continueInterrupted conversationCommand create delete mcp
      queuedMessageDelete queuedMessageEditHold queuedMessageMove queuedMessageSend queuedMessageUpdate
      queuedMessagesResume queuedMessagesSendAll rename respondToApproval respondToQuestion restartContinue
      resumeUsageLimitContinue rewind skipAsyncQuestions threadGoal`,
    automation: 'create delete runNow update',
    bots: `access.decide access.redeem avatar.upload chat.reset create delete kickoff.retry offer.answer
      sendRunAgain session.start takeOver update`,
    'bots.composio': 'add connect declineKey disconnect eventsByHand setKey setUpEvents',
    'bots.connect': 'start',
    'bots.connection': 'set',
    'bots.github': 'setDefaultBot unlink',
    'bots.googleSetup': 'answer start',
    'bots.groups': 'create delete newThread reorder send stop update',
    'bots.items.owner': 'comment mark snooze status',
    'bots.linear': 'setDefaultBot unlink',
    'bots.lookAround': 'lookNow',
    'bots.memory': 'edit forget undo',
    'bots.share': 'prepare publish stop',
    'bots.slack': 'remove saveGrant setPostAs setUpApp',
    'bots.suggestions': 'dismiss start',
    'bots.tidyUp': 'now undo',
    'bots.tools': 'add connect remove setHostMcpServers signIn.start update',
    browser: `back certificate.proceed dialogAccept dialogDismiss forward goto keyboardInsertText keypress
      mouseClick mouseDown mouseMove mouseUp mouseWheel pagePromptAnswer reload stop tabCreate`,
    chat: 'send',
    'connector.slackMirror': 'post set',
    files: `copy createDir createFile delete rename saveBegin saveCommit writeIfUnchanged
      writeTerminalArtifact`,
    folderWorkspace: 'create delete',
    git: `abortMerge abortRebase bulkStage bulkUnstage checkout commit completeMerge discard fastForward fetch
      generateCommitMessage generatePullRequestFields pull push rebaseFromBase resolveConflict stage unstage`,
    github: `addIssueComment addPRReviewComment addPRReviewCommentReply createIssue markPRDraft
      markPRReadyForReview mergePR removePRReviewers requestPRReviewers rerunPRChecks resolveReviewThread
      setPRAutoMerge setPRFileViewed updateIssue updatePR updatePRState updatePRTitle`,
    'github.project': `addIssueCommentBySlug clearItemField deleteIssueCommentBySlug updateIssueBySlug
      updateIssueCommentBySlug updateIssueTypeBySlug updateItemField updatePullRequestBySlug`,
    gitlab: `addIssueComment addMRComment createIssue mergeMR resolveMRDiscussion retryJob updateIssue updateMR
      updateMRReviewers updateMRState`,
    google: 'bot.set client.import default.set disconnect signIn.start',
    hostedReview: 'create',
    hq: `boardReview cardParts conversationDone conversationProject jobReply leaveCardPart sendCardToProject
      sendCardToProjects skipOwner workDone workReturn`,
    hqProjects: `askHqOnDesktop createVoiceTask draftClickUpReply pressCardOnDesktop rejectSlackDraft reportDecisionsOnDesktop
      restoreSlackDraft runBellActionOnDesktop runRequestOnDesktop saveIdea sendClickUpReply voiceRewrite`,
    jira: 'connect',
    linear: 'addIssueComment connect createIssue selectWorkspace updateIssue',
    managedServer: 'update',
    markdown: 'saveTab',
    mcpServers: `add agentFiles.allow copy move remove sessions.restart setAgentEnabled setSharedProcess
      setWorkspaces signIn.start signOut update`,
    notifications: 'testPush',
    'orcaAccount.signIn': 'start',
    orchestration: 'approvalAnswer workerKeepOpen',
    pairedServerAsks: 'decide',
    plugins: 'panelAction',
    pulse: 'addWaiting closeWaiting upsertPerson',
    repo: 'add clone cloneCancellable create saveSparsePreset update',
    'session.tabs': 'close createTerminal',
    'sharedBots.phone': 'accept decline provision',
    'speech.models': 'delete download',
    settings: 'updateTerminalQuickCommands',
    terminal: 'clearBuffer close rename send setAutoRestoreFit',
    threads: 'change',
    ui: 'mutateOrcaHookTrust setWorkspaceNotificationMuted',
    updater: 'download install',
    webhooks: 'delete pause rotate',
    worktree: 'create rm runApprovedSetup set sleep'
  })
)

const waits = (reason: string, groups: Record<string, string>): [string, string][] =>
  methodsOf(groups).map((method) => [method, reason])

/** Sends that may outlive a lost link, each with its reason; everything else belongs above. */
export const PHONE_SENDS_THAT_MAY_WAIT: ReadonlyMap<string, string> = new Map([
  ...waits('a chat message typed offline waits in the chat, in sight', {
    agentSession: 'send'
  }),
  ...waits('goes out together with the waiting chat message', {
    agentSession: 'setOption setTargetSelection',
    agentSessionAttachment: 'uploadAbort uploadAppend uploadCommit uploadStart',
    clipboard:
      'abortImageUpload appendImageUploadChunk commitImageUpload saveImageAsTempFile startImageUpload'
  }),
  ...waits('a picked file waits in the upload list, in sight', {
    files: 'saveAbort saveChunk uploadBegin uploadCommit'
  }),
  ...waits('marks a card done after its answer already landed', { pulse: 'markInboxDone' }),
  ...waits('records what the owner has already seen', {
    agentActivity: 'setRead',
    agentSession: 'acknowledgeAttention',
    'bots.items.owner': 'opened',
    'bots.upNext': 'seen',
    hq: 'askSeen stoppedSeen',
    hqProjects: 'markPinnedSeen',
    mobileAnnouncements: 'seen',
    pulse: 'markInboxRead'
  }),
  ...waits('opens a screen, which fills once the link is back', {
    agentSession: 'reveal',
    'bots.chat': 'open',
    files: 'open openDiff',
    orchestration: 'partyOpen',
    'session.tabs': 'activate',
    ssh: 'connect',
    terminal: 'focus',
    worktree: 'activate'
  }),
  ...waits('remembers a view choice the phone already shows; the last one wins', {
    settings: 'mutateNativeChatSessionOptions update',
    terminal: 'setDisplayMode updateViewport',
    ui: 'set setCollapsed'
  }),
  ...waits('keeps a live stream in step', {
    agentSession: 'hold liveTextShown release',
    browser: 'screencast.ack',
    'speech.dictation': 'chunk finish setup start',
    terminal: 'ackOutput openInputSession'
  }),
  ...waits('renews the phone pass by itself, not a tap of the owner', {
    pairing: 'renewPhonePass'
  }),
  ...waits('finishes a sign-in whose one-time code would be lost', {
    accounts: 'hostSignInSubmitCode',
    'bots.connect': 'redeem',
    'bots.tools': 'finishSignIn signIn.finish',
    google: 'finishSignIn',
    'mcpServers.signIn': 'finish'
  }),
  ...waits('ends work the owner already stopped', {
    accounts: 'hostSignInCancel',
    'bots.composio': 'cancelConnect',
    'bots.connect': 'cancel',
    'bots.tools': 'cancelProblems signIn.cancel',
    git: 'cancelGenerateCommitMessage cancelGeneratePullRequestFields',
    'google.signIn': 'cancel',
    mcpServers: 'cancelProblems signIn.cancel',
    'orcaAccount.signIn': 'cancel',
    repo: 'cloneCancel',
    'speech.dictation': 'cancel'
  }),
  ...waits('registers this phone with its computer', {
    notifications: 'registerPush unregisterPush',
    pairing: `delegatedMobileDevice.createOffer exchangeTicket provisionRelay registerDeviceKey`,
    runtime: 'clientCapabilities.update'
  }),
  ...waits('warms a cache; nothing the owner asked for', { worktree: 'prefetchCreateBase' })
])

/** Gives a send that never left one plain reason; a possibly delivered one keeps its own error. */
function phoneSendError(error: unknown): unknown {
  if (
    !(error instanceof Error) ||
    isRpcDeliveryUnknown(error) ||
    isLogicalClientCutoverError(error)
  ) {
    return error
  }
  return isLogicalClientSuspendedError(error) ||
    error.message.startsWith('Not connected:') ||
    error.message === 'Connection interrupted'
    ? new Error(SEND_OFFLINE)
    : error
}

/** The rule itself, around both clients: the page updates without the app, so its bridge applies it too. */
export function refusingOfflineSends(
  send: UnvalidatedRpcRequestPort['sendRequest']
): UnvalidatedRpcRequestPort['sendRequest'] {
  return (...args) => {
    const [method, params, options] = args
    if (!PHONE_SENDS_REFUSED_OFFLINE.has(method)) {
      return send(...args)
    }
    // An explicit `failWhenDisconnected` is the caller's own decision and stands.
    const failWhenDisconnected = options?.failWhenDisconnected ?? true
    return send(method, params, { ...options, failWhenDisconnected }).catch((error: unknown) => {
      throw phoneSendError(error)
    })
  }
}

export function isSendRefusedOffline(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('Not connected:')
}

/** For a tap that reads before it sends: every request refuses offline, so the read can't carry the send past a lost link. */
export function sendingNow(client: UnvalidatedRpcRequestPort): UnvalidatedRpcRequestPort {
  return {
    sendRequest: (method, params, options) =>
      client
        .sendRequest(method, params, { ...options, failWhenDisconnected: true })
        .catch((error: unknown) => {
          throw phoneSendError(error)
        })
  }
}

/** What to say when the link, not the host, stopped a send; null when the host answered. */
export function linkFailureText(error: unknown): string | null {
  if (isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error)) {
    return SEND_UNCONFIRMED
  }
  return isSendRefusedOffline(error) ? SEND_OFFLINE : null
}

export function sendFailureText(error: unknown): string {
  return linkFailureText(error) ?? (error instanceof Error ? error.message : String(error))
}

/** For a tap that reads first: the read would wait for the link and let the send out later. */
export function canSendNow(client: Pick<RpcClient, 'getState'>): boolean {
  return client.getState() === 'connected'
}

export function assertCanSendNow(client: Pick<RpcClient, 'getState'>): void {
  if (!canSendNow(client)) {
    throw new Error(SEND_OFFLINE)
  }
}
