// Custom build (approve-judge): which Claude login and endpoint a chat runs on, as its own hook sees it. The
// judge reads a held command only on that same one, so no other account or gateway receives it.

export type ClaudeRun = {
  home: string
  /** Null when unset: an explicit default folder is another Keychain login. */
  configDir: string | null
  /** False when a variable picks another key, gateway or provider than the folder's login. */
  ownAuth: boolean
}

export const CLAUDE_RUN_HEADERS = {
  home: 'X-Orca-Claude-Home',
  configDir: 'X-Orca-Claude-Config-Dir',
  auth: 'X-Orca-Claude-Auth'
} as const

/** One string for the hook's `grep -E` and for RegExp. Env scrubbing counts: it hides the others from the hook. */
export const CLAUDE_AUTH_ENV = [
  'ANTHROPIC_(API_KEY|AUTH_TOKEN|CUSTOM_HEADERS|UNIX_SOCKET|([A-Z_]+_)?BASE_URL)',
  'CLAUDE_CODE_(OAUTH_[A-Z_]+|API_KEY[A-Z_]*|API_BASE_URL|SUBPROCESS_ENV_SCRUB)',
  'CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY|MANTLE|GATEWAY|ANTHROPIC_AWS)',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR'
].join('|')

const AUTH_NAME = new RegExp(`^(?:${CLAUDE_AUTH_ENV})$`)

export const picksClaudeAuth = (names: Iterable<string>): boolean =>
  [...names].some((name) => AUTH_NAME.test(name))

export function readClaudeRun(header: (name: string) => string | null): ClaudeRun | null {
  // Node reads header bytes as latin1; a folder name may hold any letter.
  const path = (name: string): string | null => {
    const value = header(name)
    return value && Buffer.from(value, 'latin1').toString('utf8')
  }
  const home = path(CLAUDE_RUN_HEADERS.home)
  return home
    ? {
        home,
        configDir: path(CLAUDE_RUN_HEADERS.configDir),
        ownAuth: header(CLAUDE_RUN_HEADERS.auth) === 'own'
      }
    : null
}

/** Whether Claude started with `env` uses the login and endpoint of `run`; a doubt is a no. */
export function isSameClaudeRun(env: NodeJS.ProcessEnv | undefined, run: ClaudeRun): boolean {
  const set = Object.entries(env ?? {}).flatMap(([name, value]) =>
    value === undefined ? [] : [name]
  )
  return (
    run.ownAuth &&
    !picksClaudeAuth(set) &&
    env?.HOME === run.home &&
    (env.CLAUDE_CONFIG_DIR?.trim() || null) === run.configDir
  )
}
