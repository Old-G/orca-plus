// Custom build (slack-core): the Slack app a user creates for Orca+. It asks for every scope the
// notifications and Socket Mode features use, so connecting once never needs a reinstall.

export const SLACK_BOT_SCOPES = [
  'chat:write',
  'im:write',
  'im:history',
  'users:read',
  'channels:read',
  'groups:read',
  'channels:history',
  'groups:history',
  'reactions:write',
  'commands'
] as const

/** Custom build (slack-reply-reader): the owner's own token reads the DMs and threads where a chat
 *  waits for someone's answer; users:read names who answered, reactions:read finds the owner's 👾
 *  marks (hq-slack-intake); reactions:write and chat:write put his ✅ and his approved thanks (R5a). Not in the manifest — opt-in only. */
export const SLACK_READER_SCOPES = [
  'im:history',
  'im:read',
  'mpim:history',
  'mpim:read',
  'channels:history',
  'groups:history',
  // Custom build (approve-slack-names): conversations.info names a private channel the bot is not in,
  // so an Approve card shows «#channel», not a bare id.
  'groups:read',
  'users:read',
  'reactions:read',
  // Custom build (hq-slack-mentions): search.messages finds the messages that @mention the owner.
  'search:read',
  // Custom build (hq-router voice): the audio of a voice message Slack did not transcribe.
  'files:read',
  // Custom build (router feedback R5a): the owner's ✅ on a message whose 👾 task is done, and the
  // «Сделано: …» reply he approved, posted as him.
  'reactions:write',
  'chat:write'
] as const

export const SLACK_APP_MANIFEST = {
  display_information: {
    name: 'Orca Plus',
    description: 'Agent updates from Orca+, and replies back to your agents.',
    background_color: '#1d1d1f'
  },
  features: {
    app_home: {
      home_tab_enabled: false,
      messages_tab_enabled: true,
      messages_tab_read_only_enabled: false
    },
    bot_user: { display_name: 'orca-plus', always_online: true },
    slash_commands: [
      {
        command: '/orca',
        description: 'Start an agent in Orca+',
        usage_hint: '<repo> [agent] <task>',
        should_escape: false
      }
    ]
  },
  oauth_config: { scopes: { bot: [...SLACK_BOT_SCOPES] } },
  settings: {
    event_subscriptions: { bot_events: ['message.im', 'message.channels', 'message.groups'] },
    interactivity: { is_enabled: true },
    org_deploy_enabled: false,
    socket_mode_enabled: true,
    token_rotation_enabled: false
  }
}

/** Opens Slack's "create app" flow with the manifest prefilled. */
export function buildSlackCreateAppUrl(): string {
  const manifest = encodeURIComponent(JSON.stringify(SLACK_APP_MANIFEST))
  return `https://api.slack.com/apps?new_app=1&manifest_json=${manifest}`
}

export const SLACK_APPS_URL = 'https://api.slack.com/apps'
