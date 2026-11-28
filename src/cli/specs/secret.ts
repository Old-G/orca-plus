import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

// Custom build (secret-put, C6): an agent needs a key it must not see. The owner types it into an
// Orca+ window; the value goes into the project's `.env`, the agent hears only written / cancelled.

export const SECRET_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['secret', 'put'],
    summary: 'Ask the owner for a secret in an Orca+ window and write it into the project’s .env',
    usage: 'orca secret put <NAME> [--project <slug>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'project'],
    positionalArgs: ['name'],
    notes: [
      'The owner types the value in Orca+; this command never takes or prints it. It waits up to 10 minutes and says written, cancelled or timeout.',
      'The file is <project path from HQ registry.yaml>/.env; when .env is a link (worktrees), its target is written and the link stays. Mode 600; an existing NAME line is replaced.',
      'Without --project, the HQ project of the asking chat is used.',
      'NAME: letters, digits and _, not starting with a digit. Then read it in code from the environment; do not cat the .env.'
    ],
    examples: ['orca secret put STRIPE_API_KEY', 'orca secret put OPENAI_API_KEY --project app-a']
  }
]
