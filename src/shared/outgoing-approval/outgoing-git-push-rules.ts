// Custom build (outgoing-approval): which `git push` rewrites or deletes remote history.
import { isWithin } from './outgoing-own-text'
import { keysOf } from './outgoing-shell-words'

// Why: a target the shell would expand or unquote cannot be judged from its text.
const SHELL_EXPANSION = /[$`\\'"{}~]/
// Why (lead 21.12): git expands `*`, `?` and `[` in a refspec itself, so a pattern can name a shared branch.
const REFSPEC_PATTERN = /[*?[]/

const DESTRUCTIVE_PUSH_FLAG =
  /^(?:--force(?:-with-lease|-if-includes)?(?:=\S*)?|--delete|--mirror|--prune|-[a-zA-Z]*[fd][a-zA-Z]*)$/

function words(segment: string): string[] {
  return segment
    .split(/\s+/)
    .map((word) => word.replace(/^[("'`]+|[)"'`]+$/g, ''))
    .filter(Boolean)
}

const LEASE_FLAG = /^--force-(?:with-lease|if-includes)(?:=\S*)?$/
// Why: branches others build on; a lease does not make rewriting them safe.
const SHARED_BRANCH =
  /^(?:HEAD|@|main|master|custom|develop|dev|production|prod|staging|release(?:[/-].*)?)$/

function branchOf(ref: string): string {
  return (ref.split(':').at(-1) ?? ref).replace(/^\+/, '').replace(/^(?:refs\/)?heads\//, '')
}

export function isSharedBranch(branch: string): boolean {
  return SHARED_BRANCH.test(branch)
}

function readPush(segment: string): { args: string[]; refs: string[]; git: string[] } | null {
  // Why: `2>&1` and `> push.log` name no branch.
  const tokens = words(segment.replace(/\d*[<>]+&?\s*\S*/g, ' '))
  const gitAt = tokens.findIndex((token) => /(?:^|\/)git$/.test(token))
  const pushAt = tokens.indexOf('push', gitAt + 1)
  if (gitAt === -1 || pushAt === -1) {
    return null
  }
  // Why: `-o ci.skip origin` names no branch; an option's value is not one.
  const args = tokens
    .slice(pushAt + 1)
    .filter(
      (_token, at, all) =>
        !/^(?:-o|--(?:push-option|repo|receive-pack|exec))$/.test(all[at - 1] ?? '')
    )
  return {
    args,
    refs: args.filter((token) => !token.startsWith('-')).slice(1),
    git: tokens.slice(gitAt + 1, pushAt)
  }
}

/** A push that rewrites or deletes remote history: force, delete, mirror, prune, `+ref` or `:ref`. */
export function isDestructiveGitPush(segment: string): boolean {
  const push = readPush(segment)
  const destructive =
    push?.args.filter((token) => DESTRUCTIVE_PUSH_FLAG.test(token) || /^[+:]\S/.test(token)) ?? []
  if (!push || destructive.length === 0) {
    return false
  }
  // Custom build (gate-narrow, owner 17.10): a lease push to a named feature branch passes.
  return !(
    destructive.every((token) => LEASE_FLAG.test(token)) &&
    push.refs.length > 0 &&
    push.refs.every(
      (ref) =>
        !SHELL_EXPANSION.test(ref) && !REFSPEC_PATTERN.test(ref) && !isSharedBranch(branchOf(ref))
    )
  )
}

/** The branch checked out where a push runs (`folder` is its `-C` or `cd`), or null when unknown. */
export type PushBranchReader = (cwd: string | null, folder: string | null) => string | null
let readBranch: PushBranchReader = () => null

export function setPushBranchReader(read: PushBranchReader): void {
  readBranch = read
}

const FOLDER_CHANGE = /(?:^|[\n;&|({'"])\s*(?:cd|pushd)\s+("[^"]*"|'[^']*'|[^\s;&|)]+)/g
const BRANCH_CHANGE =
  /\bgit\b[^\n;|&]*\s(?:checkout(?!\s+--\s)|switch|worktree|symbolic-ref|branch\s+-\w*[mMcC])\b/
// Why: a push run on a server or in a container sends the branch checked out there.
const RUNS_ELSEWHERE = /\b(?:ssh|docker|podman(?:-remote)?|nerdctl|kubectl)\s/
const EVERY_BRANCH = /^(?:--(?:all|branches|mirror|prune|tags|delete)|-[a-zA-Z]*d[a-zA-Z]*)$/

/** The branch a push without a name sends; null when the text moves it or hides the folder. */
function currentBranch(
  git: string[],
  before: string,
  cwd: string | null,
  counts: (move: number) => boolean
): string | null {
  if (
    BRANCH_CHANGE.test(before) ||
    RUNS_ELSEWHERE.test(before) ||
    (git.length > 0 && !(git.length === 2 && git[0] === '-C'))
  ) {
    return null
  }
  const moves = [...before.matchAll(FOLDER_CHANGE)]
    .filter((move) => counts(move.index + move[0].search(/cd|pushd/)))
    .map((move) => move[1].replace(/^['"]|['"]$/g, ''))
  const folder = git[1] ?? moves.at(-1) ?? null
  // Why: a relative folder is read from the chat's own, which an earlier `cd` has left.
  const left = git[1] ? moves.length : moves.length - 1
  const hidden =
    folder !== null && (/[$`\\*?[{]|^-/.test(folder) || (!/^[~/]/.test(folder) && left > 0))
  return hidden ? null : readBranch(cwd, folder)
}

/** The destructive push reaches a shared branch, or one nothing here can name. */
export function rewritesSharedBranch(
  segment: string,
  shell: string,
  at: number,
  cwd: string | null
): boolean {
  const push = readPush(segment)
  if (!push) {
    return true
  }
  const shared = (branch: string | null): boolean => branch === null || isSharedBranch(branch)
  const before = shell.slice(0, at)
  const gitAt = shell.indexOf('git', at)
  // Why both: a `cd` in a note or a subshell moves this push nowhere, and one in a sourced text may.
  const pushesShared = (): boolean =>
    [() => true, (move: number) => isWithin(keysOf(shell), gitAt, move)].some((counts) =>
      shared(currentBranch(push.git, before, cwd, counts))
    )
  if (push.refs.length === 0) {
    return push.args.some((arg) => EVERY_BRANCH.test(arg)) || pushesShared()
  }
  return push.refs.some((ref) =>
    /^(?:HEAD|@)$/.test(ref)
      ? pushesShared()
      : SHELL_EXPANSION.test(ref) || REFSPEC_PATTERN.test(ref) || shared(branchOf(ref) || null)
  )
}
