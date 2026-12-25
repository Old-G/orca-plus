// Custom build (hq-plus-ui): the HQ switches of Settings → Workspace, found by search; kept apart
// from general-search so that file stays within its size limit.
import {
  GENERAL_SETTING_ANCHORS,
  generalSetting,
  type GeneralSearchDescriptor
} from './general-setting-anchors'
import { translate } from '@/i18n/i18n'
import { hqOpenLoopsSettingText } from './HqOpenLoopsSetting'
import { HQ_INTAKE_START_KEYWORDS, hqIntakeStartSettingText } from './HqIntakeStartSetting'
import { agentMcpProfileSettingText } from './AgentMcpProfileSetting'
import { claudeNetworkAutoContinueSettingText } from './ClaudeNetworkAutoContinueSetting'

/** Each lives on the Workspace page's folder sub-page, beside the HQ Folder. */
export function getGeneralWorkspaceHqSearchDescriptors(): GeneralSearchDescriptor[] {
  return [
    // Custom build (chat-cleanup): found by search too, not only by scrolling to it.
    generalSetting(GENERAL_SETTING_ANCHORS.folder, {
      title: translate('auto.hq.chatCleanup.settingTitle', 'Close quiet chats'),
      description: translate(
        'auto.hq.chatCleanup.settingDescription',
        'A chat read after it finished closes after 12 hours, any chat after a quiet day — like its ×, so History reopens it. Chats that work, wait for you or for an answer, pinned or marked ones stay. Report only lists them in HQ Reports.'
      ),
      keywords: ['hq', 'chats', 'close', 'cleanup', 'tabs', 'sessions']
    }),
    // Custom build (hq-plus-ui)
    generalSetting(GENERAL_SETTING_ANCHORS.folder, {
      title: translate(
        'auto.hqPlus.popups.settingTitle',
        'Show HQ events in the HQ+ feed instead of popups'
      ),
      description: translate(
        'auto.hqPlus.popups.settingDescription',
        "Finished chats, Approve, Slack requests, people's answers, limits and handoffs become cards in HQ+ with an unread count on HQ+, instead of toasts on the right. Off brings the toasts back. Desktop and phone notifications are not changed."
      ),
      keywords: ['hq', 'hq+', 'toasts', 'popups', 'feed', 'notifications']
    }),
    // Custom build (hq-plus-sessions)
    generalSetting(GENERAL_SETTING_ANCHORS.folder, {
      title: translate('auto.hq.sessionDispatcher.settingTitle', 'Session dispatcher'),
      description: translate(
        'auto.hq.sessionDispatcher.settingDescription',
        'Work handed to a thread goes to its chat while it has room and was active in the last 12 hours, else to a new chat that starts from the last report. A chat you are in is left alone; a project gets at most two live chats. Report only writes what it would do to the HQ+ journal. Handoffs have their own switch below.'
      ),
      keywords: ['hq', 'hq+', 'sessions', 'chats', 'dispatcher', 'handoff', 'queue']
    }),
    // Custom build (hq-handoff-auto)
    generalSetting(GENERAL_SETTING_ANCHORS.folder, {
      title: translate('auto.hq.handoffAutoStart.settingTitle', 'New chat after a handoff'),
      description: translate(
        'auto.hq.handoffAutoStart.settingDescription',
        'When a chat runs out of context and saves a handoff, a new chat in the same project starts from it in the background as soon as the file is written, also for a chat on your screen. One handoff gets one new chat, even if the old chat starts one itself. The old chat stays open with a link to the new one; close it when you like. A chat stopped on a limit waits until it lifts. Works whatever the session dispatcher is set to.'
      ),
      keywords: ['hq', 'hq+', 'handoff', 'context', 'new chat', 'continue', 'sessions']
    }),
    // Custom build (network auto-continue)
    generalSetting(GENERAL_SETTING_ANCHORS.folder, {
      ...claudeNetworkAutoContinueSettingText(),
      keywords: ['claude', 'network', 'connection', 'offline', 'continue', 'retry', 'resume']
    }),
    // Custom build (lean-mcp)
    generalSetting(GENERAL_SETTING_ANCHORS.folder, {
      ...agentMcpProfileSettingText(),
      keywords: ['mcp', 'lean', 'worker', 'review', 'tools', 'context', 'limits', 'tokens']
    }),
    // Custom build (hq-intake-light)
    generalSetting(GENERAL_SETTING_ANCHORS.folder, {
      ...hqIntakeStartSettingText(),
      keywords: HQ_INTAKE_START_KEYWORDS
    }),
    // Custom build (hq-request-ledger)
    generalSetting(GENERAL_SETTING_ANCHORS.folder, {
      title: translate('auto.hq.ledger.settingTitle', 'Conversations'),
      description: translate(
        'auto.hq.ledger.settingDescription',
        'Slack DMs, threads you take part in and mentions are read every half minute into conversations. On: one card per conversation that waits on you, updated in place. Shadow: conversations are kept beside the old cards, nothing shown changes.'
      ),
      keywords: ['hq', 'hq+', 'ledger', 'conversations', 'slack', 'cards']
    }),
    // Custom build (hq-open-loops)
    generalSetting(GENERAL_SETTING_ANCHORS.folder, {
      ...hqOpenLoopsSettingText(),
      keywords: ['hq', 'hq+', 'waitings', 'open loops', 'slack', 'clickup', 'notes']
    })
  ]
}
