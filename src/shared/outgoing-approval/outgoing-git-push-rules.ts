// Custom build (outgoing-approval): which `git push` rewrites or deletes remote history.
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
  /^(?:HEAD|main|master|develop|dev|production|prod|staging|release(?:[/-].*)?)$/

/** A push that rewrites or deletes remote history: force, delete, mirror, prune, `+ref` or `:ref`. */
export function isDestructiveGitPush(segment: string): boolean {
  const tokens = words(segment)
  const gitAt = tokens.findIndex((token) => /(?:^|\/)git$/.test(token))
  const pushAt = tokens.indexOf('push', gitAt + 1)
  if (gitAt === -1 || pushAt === -1) {
    return false
  }
  const args = tokens.slice(pushAt + 1)
  const destructive = args.filter(
    (token) => DESTRUCTIVE_PUSH_FLAG.test(token) || token.startsWith('+') || token.startsWith(':')
  )
  if (destructive.length === 0) {
    return false
  }
  // Custom build (gate-narrow, owner 17.10): a lease push to a named feature branch passes.
  const refs = args.filter((token) => !token.startsWith('-')).slice(1)
  return !(
    destructive.every((token) => LEASE_FLAG.test(token)) &&
    refs.length > 0 &&
    refs.every(
      (ref) =>
        !SHELL_EXPANSION.test(ref) &&
        !REFSPEC_PATTERN.test(ref) &&
        !SHARED_BRANCH.test((ref.split(':').at(-1) ?? ref).replace(/^refs\/heads\//, ''))
    )
  )
}

/** Custom build (auto-approve, lead 21.12): a rewrite of a shared branch, or of one the text cannot name, is prod. */
export function gitPushHold(command: string): 'prod' | 'other' {
  const shared = command
    .split(/[\n;|&]+/)
    .filter((segment) => isDestructiveGitPush(segment))
    .some((segment) => {
      const tokens = words(segment)
      const refs = tokens
        .slice(tokens.indexOf('push') + 1)
        .filter((t) => !t.startsWith('-'))
        .slice(1)
      return (
        refs.length === 0 ||
        refs.some((ref) => {
          const branch = (ref.split(':').at(-1) ?? ref)
            .replace(/^\+/, '')
            .replace(/^refs\/heads\//, '')
          return (
            SHELL_EXPANSION.test(ref) ||
            REFSPEC_PATTERN.test(ref) ||
            branch === '' ||
            branch === 'custom' ||
            SHARED_BRANCH.test(branch)
          )
        })
      )
    })
  return shared ? 'prod' : 'other'
}
