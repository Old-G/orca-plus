// Custom build (approve-judge): which Claude login and endpoint a chat runs on, as its own hook sees it. The
// judge reads a held command only on that same one, so no other account or gateway receives it.
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { isPrivateSetting } from '../../claude-accounts/profiles/setup/claude-profile-private-settings'
import { isPlainRecord } from '#shared/validation/plain-record'

export type ClaudeRun = {
  home: string
  /** Null when unset: an explicit default folder is another Keychain login. */
  configDir: string | null
  /** Where Claude read the project's settings. */
  projectDir: string
  /** False when a variable picks another key, gateway or provider than the folder's login. */
  ownAuth: boolean
}

export const CLAUDE_RUN_HEADERS = {
  home: 'X-Orca-Claude-Home',
  configDir: 'X-Orca-Claude-Config-Dir',
  projectDir: 'X-Orca-Claude-Project-Dir',
  auth: 'X-Orca-Claude-Auth'
} as const

/** One string for the hook's `grep -E` and for RegExp. Env scrubbing counts: it hides the others from the hook. */
export const CLAUDE_AUTH_ENV = [
  'ANTHROPIC_(API_KEY|AUTH_TOKEN|CUSTOM_HEADERS|UNIX_SOCKET|PROFILE|CONFIG_DIR|ORGANIZATION_ID|WORKSPACE_ID)',
  'ANTHROPIC_(FEDERATION_[A-Z_]+|([A-Z_]+_)?BASE_URL)',
  'CLAUDE_CODE_(OAUTH_[A-Z_]+|CUSTOM_OAUTH_URL|SESSION_ACCESS_TOKEN|API_KEY[A-Z_]*|API_BASE_URL|SUBPROCESS_ENV_SCRUB)',
  'CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY|MANTLE|GATEWAY[A-Z_]*|ANTHROPIC_[A-Z_]+)',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR'
].join('|')

const AUTH_NAME = new RegExp(`^(?:${CLAUDE_AUTH_ENV})$`)

/** A path as the hook sends it, `[/a/b]`: HTTP drops the spaces at a header's ends. Undefined when unreadable. */
function pathIn(value: string | null): string | undefined {
  const sent = value && /^\[(.*)\]$/.exec(value)?.[1]
  // Node reads header bytes as latin1; a folder name may hold any letter.
  const path = sent && Buffer.from(sent, 'latin1').toString('utf8')
  // Why absolute: a relative folder is another one where the judge runs.
  return path && isAbsolute(path) && !path.includes('\uFFFD') ? path : undefined
}

/** Null when the hook named no login that can be compared. */
export function readClaudeRun(header: (name: string) => string | null): ClaudeRun | null {
  const home = pathIn(header(CLAUDE_RUN_HEADERS.home))
  const projectDir = pathIn(header(CLAUDE_RUN_HEADERS.projectDir))
  const config = header(CLAUDE_RUN_HEADERS.configDir)
  const configDir = config === null ? null : pathIn(config)
  return home && projectDir && configDir !== undefined
    ? { home, configDir, projectDir, ownAuth: header(CLAUDE_RUN_HEADERS.auth) === 'own' }
    : null
}

/** Whether project settings at `folder` or above it name a key helper, gateway or provider. */
async function settingsPickAuth(folder: string): Promise<boolean> {
  for (const file of ['settings.json', 'settings.local.json']) {
    try {
      const settings: unknown = JSON.parse(await readFile(join(folder, '.claude', file), 'utf8'))
      if (!isPlainRecord(settings)) {
        return true
      }
      const env = isPlainRecord(settings.env) ? Object.keys(settings.env) : []
      if (
        [...Object.keys(settings), ...env].some((n) => isPrivateSetting(n) || AUTH_NAME.test(n))
      ) {
        return true
      }
    } catch (error) {
      const code: unknown = error instanceof Error ? Reflect.get(error, 'code') : null
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        return true
      }
    }
  }
  const parent = dirname(folder)
  return parent !== folder && settingsPickAuth(parent)
}

/** Whether Claude started in `cwd` with `env` uses the login and endpoint of `run`; a doubt is a no. */
export async function isSameClaudeRun(
  env: NodeJS.ProcessEnv | undefined,
  cwd: string,
  run: ClaudeRun
): Promise<boolean> {
  const overridden = Object.entries(env ?? {}).some(
    ([name, value]) => value !== undefined && AUTH_NAME.test(name)
  )
  return (
    run.ownAuth &&
    !overridden &&
    env?.HOME === run.home &&
    (env.CLAUDE_CONFIG_DIR ?? null) === run.configDir &&
    !(await settingsPickAuth(cwd)) &&
    !(await settingsPickAuth(run.projectDir))
  )
}
