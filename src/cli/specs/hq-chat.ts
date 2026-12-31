// Custom build (hq-plus-reports, hq-lead-of): `orca chat send` and `orca hq lead`.
import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const HQ_CHAT_COMMAND_SPECS: CommandSpec[] = [
  {
    // Custom build (hq-lead-of, A1)
    path: ['hq', 'lead'],
    summary: 'Find the current Lead or supervising chat and check whether it is open',
    usage: 'orca hq lead [--plan <file>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'plan'],
    notes: [
      'Uses the Lead chat line of the plan in HQ/runs. Use --plan to select a specific file.',
      'If no plan names this chat, an explicit delegation can identify its supervising chat. The JSON plan field is null in that case.',
      'A Lead that handed off is followed to the chat that continues it. A Lead handover rewrites the line by itself, so the answer is the Lead now.',
      '`orca chat send lead "…"` sends to the same chat; a worker never needs to look the address up.'
    ],
    examples: ['orca hq lead', 'orca hq lead --plan 2026-11-28-acme-refunds --json']
  },
  {
    // Custom build (hq-plus-reports)
    path: ['chat', 'send'],
    summary: 'Hand a message to the open chat working on a thread',
    usage:
      'orca chat send <project>/<task>|<session id>|lead <text> [--reply-to <journal id>] [--source <url>] [--revive] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'address', 'text', 'reply-to', 'revive', 'source'],
    booleanFlags: ['revive'],
    positionalArgs: ['address', 'text'],
    notes: [
      // Custom build (chat-send-anywhere)
      'To a chat of any room, by its thread address or its sessionId (`orca hq sessions --json` lists both).',
      // Custom build (hq-lead-of, A1)
      '`lead` targets the same Lead or supervising chat as `orca hq lead`.',
      // Custom build (chat-send-live, A2)
      'An explicit send to a closed Lead tries to reopen the chat. When several chats share an address, specify the sessionId.',
      'A Claude chat at work reads the message in the turn it runs, once its current step ends or its question is answered; a Codex chat reads it after the turn.',
      '--reply-to quotes the journal entry it answers, so the other chat sees what it replies to.',
      // Custom build (owner 10.12)
      "--source <url> names the ClickUp comment, email, GitLab comment or Slack message the text passes on: the owner's Router shows «✓ went to <chat>» with it. Without it, chat-to-chat messages make no card."
    ]
  },
  {
    // Custom build (hq-chat-pin, owner 19.12)
    path: ['chat', 'pin'],
    summary: 'Pin a chat: HQ cleanup never closes it and messages to it are never batched',
    usage: 'orca chat pin <session id|8-char prefix|project/task> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'target'],
    positionalArgs: ['target'],
    notes: [
      'A thread address that several chats share is refused with the list; pin one by its sessionId.',
      'A chat that handed off is followed to the chat that continues it.'
    ],
    examples: ['orca chat pin 1a2b3c4d']
  },
  {
    path: ['chat', 'unpin'],
    summary: 'Take the pin off a chat: cleanup may close it again',
    usage: 'orca chat unpin <session id|8-char prefix|project/task> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'target'],
    positionalArgs: ['target'],
    examples: ['orca chat unpin 1a2b3c4d']
  }
]
