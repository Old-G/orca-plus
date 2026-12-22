// Custom build (approve-short-list, owner 22.12: «я только валидирую, когда отправляю текст людям»): the
// only shell calls that keep a card besides messages to people — what nobody can take back. All else
// passes; the wide rules (outgoing-shell-rules.ts) journal what they match, so a form missed here leaves a
// line, not a card. Keep it short: answer a finding by a plainer rule, never by reading more shell.
import type { OutgoingHoldClass } from './outgoing-action'
import { isDestructiveGitPush, rewritesSharedBranch } from './outgoing-git-push-rules'
import { deletesWholeRepo, dropsDockerVolumes } from './outgoing-hold-class'
import { goesOnlyToOwnHosts, removesServerData } from './outgoing-remote-own-rules'
import { serverPlaces } from './outgoing-remote-scope'
import { REMOTE_DB_URL_RULE } from './outgoing-remote-write'
import {
  changesForeignHost,
  grantsServerAccess,
  START,
  writesServerDatabase
} from './outgoing-shell-remote'
import { contextKeys } from './outgoing-shell-words'

export type ShellRule = {
  service: string
  operation: string
  pattern: RegExp
  /** What the call is for auto-approve. */
  hold: OutgoingHoldClass
  /** Loopback-only calls are exempt: `segment` checks each matched command, `command` the whole text. */
  hostScope?: 'segment' | 'command'
  /** Narrows a match: only matched commands this accepts are held. */
  holds?: (segment: string, command: string, cwd: string | null, at: number, raw: string) => boolean
}

export const DELETE_METHOD = String.raw`['"]?DELETE\b`

// Why a `;` does not end the call: `-H "Content-Type: application/json; charset=utf-8" -d …`.
export const CURL_SEND = new RegExp(
  String.raw`${START}curl\b[^\n|]*?\s(?:-[A-Za-z]*[dFT][A-Za-z]*(?=[\s'"@{=]|$)|--data[\w-]*|--form[\w-]*|--json|--upload-file|-[A-Za-z]*X\s*['"]?(?:POST|PUT|PATCH)\b|--request[=\s]+['"]?(?:POST|PUT|PATCH)\b)`
)
export const GIT_PUSH = new RegExp(
  String.raw`${START}git\s+(?:(?:-C|-c|--git-dir|--work-tree)\s+\S+\s+|--?[\w-]+(?:=\S+)?\s+)*push\b`
)
export const RSYNC_DELETE = new RegExp(
  String.raw`${START}rsync\s[^\n;|&]*--(?:delete|remove-source-files)`
)
const LOCAL_PATH_VARIABLE = /^(?:HOME|PWD|TMPDIR)$/

/** Where an rsync that deletes works: any doubt about a host is `server`, a hidden path is `unsure`. */
export function rsyncReach(call: string, shell: string, at: number): 'server' | 'unsure' | 'here' {
  // Why any colon (Codex r2): a quoted, bracketed or `-e` destination is remote too.
  if (/:|\s-e\b/.test(call) || serverPlaces(shell, contextKeys(shell))(at)) {
    return 'server'
  }
  const names = new Set<string>()
  const collect = (text: string): void => {
    for (const [, name] of text.matchAll(/\$\{?(\w+)/g)) {
      names.add(name)
    }
  }
  collect(call)
  let reach: 'unsure' | 'here' = 'here'
  // A Set walks what is added on the way: `P=$R/dist` leads to R.
  for (const name of names) {
    const values = [
      ...shell.matchAll(
        new RegExp(String.raw`(?<![\w$./-])${name}=("[^"\n]*"|'[^'\n]*'|[^\s;&|]*)`, 'g')
      )
    ].map(([, value]) => value)
    if (values.some((value) => value.includes(':'))) {
      return 'server'
    }
    if (values.length === 0 && !LOCAL_PATH_VARIABLE.test(name)) {
      reach = 'unsure'
    }
    values.forEach(collect)
  }
  return reach
}

const REMOTE_DELETE = { service: 'remote', operation: 'delete on a server or database' }
const REMOTE_WRITE = { service: 'remote', operation: 'write to a server database or config' }

/** What nobody has read runs on a host off the owner's list (`FedScripts.unread`). */
export const UNREAD_SCRIPT_RULE: ShellRule = {
  service: 'remote',
  operation: 'run an unread script on a server',
  hold: 'prod',
  pattern: /^/,
  holds: (_segment, shell) => !goesOnlyToOwnHosts(shell)
}

/** Judged on the command without the text it only writes (`withoutFileText`). */
export const IRREVERSIBLE_RULES: ShellRule[] = [
  {
    service: 'git',
    operation: 'force or delete push',
    hold: 'prod',
    pattern: GIT_PUSH,
    holds: (segment, shell, cwd, at) =>
      isDestructiveGitPush(segment) && rewritesSharedBranch(segment, shell.slice(0, at), cwd)
  },
  {
    service: 'GitHub',
    operation: 'gh delete',
    hold: 'prod',
    pattern: new RegExp(String.raw`${START}gh\s+repo\s+delete\b`)
  },
  {
    service: 'GitLab',
    operation: 'glab delete',
    hold: 'prod',
    pattern: new RegExp(String.raw`${START}glab\s+repo\s+delete\b`)
  },
  {
    service: 'GitHub/GitLab',
    operation: 'api delete',
    hold: 'prod',
    pattern: new RegExp(
      String.raw`${START}(?:gh|glab)\s+api\b[^\n;|]*\s(?:-X\s*${DELETE_METHOD}|--method[=\s]+${DELETE_METHOD})`
    ),
    holds: deletesWholeRepo
  },
  {
    service: 'HTTP',
    operation: 'curl delete',
    hold: 'prod',
    pattern: new RegExp(
      String.raw`${START}curl\b[^\n;|]*?\s(?:-[A-Za-z]*X\s*${DELETE_METHOD}|--request[=\s]+${DELETE_METHOD})`
    ),
    hostScope: 'segment'
  },
  {
    service: 'HTTP',
    operation: 'wget delete',
    hold: 'prod',
    pattern: new RegExp(String.raw`${START}wget\b[^\n;|]*--method[=\s]+${DELETE_METHOD}`),
    hostScope: 'segment'
  },
  {
    service: 'HTTP',
    operation: 'httpie delete',
    hold: 'prod',
    pattern: new RegExp(String.raw`${START}(?:https?|xh)\s+(?:-\S+\s+)*DELETE\s`),
    hostScope: 'segment'
  },
  {
    ...REMOTE_WRITE,
    hold: 'prod',
    pattern: /^/,
    holds: (_segment, shell) => writesServerDatabase(shell)
  },
  REMOTE_DB_URL_RULE,
  {
    ...REMOTE_DELETE,
    hold: 'prod',
    pattern: /^/,
    holds: (_segment, shell) => removesServerData(shell)
  },
  {
    // Codex 22.12: an rsync that deletes on a remote side drops server files.
    ...REMOTE_DELETE,
    hold: 'prod',
    pattern: RSYNC_DELETE,
    holds: (segment, shell, _cwd, at) => rsyncReach(segment, shell, at) === 'server'
  },
  {
    // Codex pre-ship 22.12: a remote Docker context is no ssh call; lost volumes are lost anywhere.
    ...REMOTE_DELETE,
    hold: 'prod',
    // Why anchored: one look at the whole command, however many times it names docker.
    pattern: /^[\s\S]*?\b(?:docker|podman|nerdctl)\b/i,
    holds: (_segment, shell) => dropsDockerVolumes(shell)
  },
  {
    service: 'remote',
    operation: 'write to a server off the list',
    hold: 'prod',
    pattern: /^/,
    holds: (_segment, shell) => changesForeignHost(shell)
  },
  {
    service: 'remote',
    operation: 'give access to a server',
    hold: 'prod',
    pattern: /^/,
    holds: (_segment, shell) => grantsServerAccess(shell)
  },
  {
    service: 'deploy',
    operation: 'destroy',
    hold: 'prod',
    pattern: new RegExp(
      String.raw`${START}(?:kubectl(?=\s)[^\n;|&]*?\sdelete\s|(?:npm|pnpm|yarn)\s+unpublish\b|(?:helm|terraform|tofu|pulumi|fly(?:ctl)?|aws|gcloud|az|doctl|hcloud|heroku|vercel|netlify|wrangler|stripe)(?=\s)[^\n;|&]*?(?:[\s:]|\s--?)(?:delete[\w-]*|destroy|terminate[\w-]*|uninstall|purge|remove|rm|rb|refunds?|payouts?|transfers?)(?![\w-]))`
    )
  }
]
