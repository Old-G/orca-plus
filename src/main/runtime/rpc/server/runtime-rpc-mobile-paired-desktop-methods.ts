import {
  SHARED_BOTS_PHONE_ACCEPT_METHOD,
  SHARED_BOTS_PHONE_DECLINE_METHOD,
  SHARED_BOTS_PHONE_LIST_METHOD,
  SHARED_BOTS_PHONE_PROVISION_METHOD
} from '../../../../shared/bots/sharing/bot-share-phone'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { MOBILE_MANAGED_SERVER_RPC_METHODS } from './runtime-rpc-mobile-host-update-methods'

/** Phone methods the relaying Mac always answers itself, even when the call names a server. */
export const PAIRED_DESKTOP_METHODS = [
  // Custom build (hq-mobile): HQ lives on the Mac — its requests, their decisions and ClickUp replies.
  'hqProjects.slackDrafts',
  'hqProjects.rejectSlackDraft',
  'hqProjects.restoreSlackDraft',
  'hqProjects.draftClickUpReply',
  'hqProjects.sendClickUpReply',
  'hqProjects.runRequestOnDesktop',
  'hqProjects.runBellActionOnDesktop',
  'hqProjects.pressCardOnDesktop',
  // Custom build (hq-reports): HQ's reports and the decisions on them.
  'hqProjects.reports',
  'hqProjects.reportDecisionsOnDesktop',
  // Custom build (chat-kept-while-shown): the chats the phone shows, kept open by the Mac's cleanup.
  'hqProjects.shownChats',
  // Custom build (hq-mobile-messenger): the rest of HQ's messenger on the phone, and its voice prompts.
  'hqProjects.chatList',
  'hqProjects.pinnedCounts',
  'hqProjects.markPinnedSeen',
  'hqProjects.spaces',
  'hqProjects.list',
  'hqProjects.wikiTree',
  'hqProjects.wikiPage',
  'hqProjects.settings',
  'hqProjects.voiceRewrite',
  'hqProjects.saveIdea',
  'hqProjects.createVoiceTask',
  'pulse.feed',
  // Custom build (hq-plus-phone): HQ+ on the phone — its feed, a reply into a
  // thread, a card marked done (approval cards refuse), and «Write to HQ» for the Ask HQ chat.
  'hq.feed',
  'hq.boardReview',
  // Custom build (hq-stopped-line): the owner opened the line of a chat that ended.
  'hq.stoppedSeen',
  'chat.send',
  'pulse.markInboxDone',
  'hqProjects.askHqOnDesktop',
  // Custom build (hq-closed-loop): a background job's card answered, and People with a person's card.
  'hq.jobReply',
  // Custom build (hq-send-to-project): an incoming card sent to a project's lead, and what that would do.
  'hq.sendCardToProject',
  'hq.projectLeadStates',
  'hq.sendCardToProjects',
  'hq.cardParts',
  'hq.leaveCardPart',
  // Custom build (hq-ledger-sources): «Done» on the card of an MR or a mail thread.
  'hq.conversationDone',
  'hq.conversationUnsent',
  'hq.conversationNotInWork',
  'hq.conversationToWork',
  // Custom build (hq-project-cards): the phone's project chip on a conversation and «Skip» on a chat's
  // question — the phone already calls both, and they were refused.
  'hq.conversationProject',
  'hq.skipOwner',
  // Custom build (oge-hint): what OGE wrote down for an incoming card, a line on it.
  'hq.ogeHints',
  // Custom build (owner-asks): his messages in the chats, and that he read an answer.
  'hq.ownerAsks',
  'hq.askSeen',
  'hq.showAsks',
  // Custom build (hq-progress-phone): Progress — the plans' stages, a chat's place, a plan
  // or report in runs/; Done and its undoing, which take only the owner's word (rpc-caller-owner.ts).
  // Never `hq.sessions`: its `run` starts the Mac's sweep.
  'hq.workStages',
  'hq.workDone',
  'hq.workReturn',
  'hq.liveChat',
  'hqProjects.runsPage',
  'hqProjects.people',
  'hqProjects.person',
  // Its notes, waitings and bell, which live in the Mac's pulse database.
  'pulse.snapshot',
  'pulse.upsertPerson',
  'pulse.addWaiting',
  'pulse.closeWaiting',
  'pulse.listInbox',
  'pulse.markInboxRead',
  // Device and pairing concerns of the phone's own pairing.
  'mobileWeb.bundle.brotliRange',
  'mobileWeb.bundle.chunk',
  'mobileWeb.bundle.localeCatalog',
  'mobileWeb.bundle.manifest',
  'mobileWeb.bundle.range',
  'notifications.getMissedSince',
  'notifications.registerPush',
  'notifications.subscribe',
  'notifications.testPush',
  'notifications.unregisterPush',
  'notifications.unsubscribe',
  'pairing.getEndpoints',
  'pairing.getDirectEndpoints',
  'pairing.provisionRelay',
  'pairing.registerDeviceKey',
  'pairing.exchangeTicket',
  'pairing.renewPhonePass',
  // The agents shared with this computer's account, and the phone's own key to each.
  SHARED_BOTS_PHONE_LIST_METHOD,
  SHARED_BOTS_PHONE_PROVISION_METHOD,
  SHARED_BOTS_PHONE_ACCEPT_METHOD,
  SHARED_BOTS_PHONE_DECLINE_METHOD,
  // The configured servers the desktop shows, and their workspace lists as it last fetched them.
  'mobileRelay.hosts.list',
  'mobileRelay.hosts.worktrees',
  'mobileRelay.hosts.unwatchRows',
  // The sidebar's Project grouping inputs, as the desktop window last published them.
  'mobileRelay.projectSections',
  'speech.dictation.cancel',
  'speech.dictation.chunk',
  'speech.dictation.finish',
  'speech.dictation.setup',
  'speech.dictation.start',
  'speech.models.delete',
  'speech.models.download',
  'speech.models.list',
  // The Mac also forwards it to every open server connection of that phone.
  'runtime.clientCapabilities.update',
  // The Mac republishes host changes it already observes.
  'runtime.clientEvents.subscribe',
  'runtime.clientEvents.unsubscribe',
  // Its shell has no network: the host that served the page fetches a Markdown file's remote images.
  'linkPreview.image',
  'diagnostics.memory',
  'stats.summary',
  'ui.get',
  'ui.mutateOrcaHookTrust',
  'ui.recordFeatureInteraction',
  'ui.set',
  'ui.setWorkspaceNotificationMuted',
  // The desktop's accounts pane and project pickers target its active runtime, not a workspace's host.
  'accounts.consumeCodexResetCredit',
  'accounts.useClaudeResetGrant',
  // Adds or re-authenticates a Claude/Codex account on the Mac whose accounts.list the phone shows.
  'accounts.hostSignInCancel',
  'accounts.hostSignInStart',
  'accounts.hostSignInSubmitCode',
  'accounts.hostSignInWait',
  'accounts.list',
  // The paired desktop owns the cloud session. Phones may only read the library.
  'artifacts.mobileAvailability',
  'artifacts.mobileList',
  'accounts.renameClaude',
  'accounts.renameCodex',
  'accounts.usageLimitedAgents',
  'accounts.continueLimitedAgents',
  'accounts.selectClaude',
  'accounts.selectCodex',
  'accounts.selectCodexForTarget',
  // OpenCode and Devin profiles, listed in the same accounts.list snapshot.
  'accounts.selectData',
  'accounts.subscribe',
  'accounts.unsubscribe',
  'github.project.addIssueCommentBySlug',
  'github.project.clearItemField',
  'github.project.deleteIssueCommentBySlug',
  'github.project.listAccessible',
  'github.project.listAssignableUsersBySlug',
  'github.project.listIssueTypesBySlug',
  'github.project.listLabelsBySlug',
  'github.project.listViews',
  'github.project.resolveRef',
  'github.project.updateIssueBySlug',
  'github.project.updateIssueCommentBySlug',
  'github.project.updateIssueTypeBySlug',
  'github.project.updateItemField',
  'github.project.updatePullRequestBySlug',
  'github.project.viewTable',
  'github.project.workItemDetailsBySlug',
  // User preferences live on the Mac; the phone's settings screens mirror the desktop's.
  'settings.get',
  'settings.getTerminalQuickCommands',
  'settings.mutateNativeChatSessionOptions',
  'settings.update',
  'settings.updateTerminalQuickCommands',
  'terminal.getAutoRestoreFit',
  'terminal.setAutoRestoreFit',
  // The desktop's own repo icons, as small data URLs.
  'sidebarInputs.repoIcons',
  ...MOBILE_MANAGED_SERVER_RPC_METHODS,
  // Per-section collapse and the sidebar feed exist only with ORCA_SIDEBAR_INPUTS=main.
  ...(ORCA_SIDEBAR_INPUTS_IS_MAIN ? (['ui.setCollapsed', 'sidebarInputs.read'] as const) : [])
] as const
