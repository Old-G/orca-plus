// Custom build (prod-write, Codex 13.12): a .env uploaded to a server is a server config write.
import { readWords, type Word } from './outgoing-shell-words'

// Why `*` (Codex 14.12): Next.js and Vite keep production overrides in `.env.production.local`.
// Why any character but a separator in a suffix (round 6): `.env.préproduction.local`, `.env.$STAGE`
// and the rsync pattern `.env.production.*` name env files too.
export const ENV_FILE = /(?:^|[\s/'"=<>:])\.env(?:\.[^\s/'"=<>:;|&().]+)*(?=$|[\s'";|&)<>])/

// Why (Codex 13.12): `scp .env host:/opt/app/ && ssh host restart` uploads the server's config before
// the ssh call, so an upload is its own rule, whatever ssh call follows or whether one does.
const TRANSFER_CALL = /(?:^|[\s;&|(\x60{"']|\$\()((?:[^\s;&|()<>'"\x60]*\/)?(scp|rsync))(?=[ \t])/g
const REMOTE_PATH = /^(?:[\w.@-]+:(?!\/\/)|(?:[\w.-]+@)?\[[^\]]+\]:|(?:scp|rsync):\/\/)/
// Why: an option's value is no file to copy — `rsync --exclude .env dist/ host:/opt/app/` sends none.
const TAKES_VALUE: Record<string, RegExp> = {
  scp: /^-[iFoPclSJDX]$/,
  rsync:
    /^(?:-[efTBM]|--(?:exclude|include|filter|exclude-from|include-from|files-from|rsh|rsync-path|log-file|password-file|temp-dir|chmod|chown|backup-dir|suffix|compare-dest|link-dest|copy-dest|partial-dir|out-format|bwlimit|timeout|port))$/
}
// Why: an rsync dry run or listing writes nothing on the server.
const RSYNC_READ_ONLY = /^(?:--dry-run|--list-only|-n)$/
// rsync short options that take a value; in a group like `-avf+ .env` the rest of the word is it.
const RSYNC_SHORT_VALUE = /[efTBM]/

/**
 * A grouped rsync short-option word (`-av`, `-avf+ .env`, `-ave`): the plain flags before the first
 * value-taking option, that option and its attached value ('' when the value is the next word).
 */
function shortGroup(text: string): { flags: string; option?: string; value?: string } | null {
  if (!/^-[a-zA-Z]{2}/.test(text)) {
    return null
  }
  const at = text.slice(1).search(RSYNC_SHORT_VALUE) + 1
  if (at === 0) {
    return /^-[a-zA-Z]+$/.test(text) ? { flags: text.slice(1) } : null
  }
  return { flags: text.slice(1, at), option: `-${text[at]}`, value: text.slice(at + 1) }
}

// Why: a filter rule that keeps a file from being sent — `- .env`, `exclude .env`, `hide .env` — with at
// most the `/`, `s` or `p` modifiers. `!` reverses the match (`exclude,! .env` sends only the .env,
// Codex 14.12) and `r` leaves the sender alone, so a rule with any other modifier keeps nothing back.
const KEEPS_BACK_RULE = /^(?:(?:exclude|hide)(?:,[/sp]*)?|[-H][/sp]*)[\s_]/
/**
 * An include or filter rule naming a .env, unless the filter rule keeps it from being sent. With
 * `--delete` any rule naming it counts (Codex 14.12): `hide .env` or `--delete-excluded` can remove
 * the server's .env.
 */
function selectsEnvFile(option: string, value: string, deletes: boolean): boolean {
  if (!patternMatchesEnv(option, value) || !/^(?:--include|--exclude|--filter|-f)$/.test(option)) {
    return false
  }
  return (
    deletes || option === '--include' || (option !== '--exclude' && !KEEPS_BACK_RULE.test(value))
  )
}

const ENV_NAMES = ['.env', '.env.production', '.env.production.local', '.env.local']
/**
 * Whether the rule's pattern — the whole value, or a filter rule's text after its `+` or `include` —
 * matches an env file (Codex 14.12, round 6): rsync globs `.env*`, `.env.[a-z]*` or
 * `/.env.production.*` send them too.
 */
function patternMatchesEnv(option: string, value: string): boolean {
  const pattern = /^(?:--filter|-f)$/.test(option) ? value.trim().replace(/^\S+?[\s_]/, '') : value
  if (/\.env\b/.test(pattern)) {
    return true
  }
  // Why: a pattern ending in `/` (`--include='*/'`) matches directories only.
  if (!/[*?[]/.test(pattern) || pattern.endsWith('/')) {
    return false
  }
  const source = pattern
    .replace(/^\//, '')
    .replace(/[.+^${}()|\\]/g, '\\$&')
    .replace(/\*\*|\*|\?/g, (glob) => (glob === '**' ? '.*' : glob === '*' ? '[^/]*' : '[^/]'))
  try {
    const glob = new RegExp(`(?:^|/)${source}$`)
    return ENV_NAMES.some((name) => glob.test(name))
  } catch {
    return true
  }
}

// One shell word of quoted and bare pieces glued together (`--include='.env*'`).
const GLUED_WORD = /^(?:"(?:[^"\\$`]|\\.)*"|'[^']*'|\\[^\n]|[^\s'"\\;&|()<>`$])+/
/**
 * The words of the transfer call when each is plain glued pieces — no expansion, redirection or
 * substitution — unquoted as the shell would; null otherwise.
 */
function readGluedWords(text: string, from: number): Word[] | null {
  const words: Word[] = []
  let i = from
  for (;;) {
    while (/[ \t]/.test(text[i] ?? '')) {
      i++
    }
    // Why: `#` starting a word comments out the rest (Codex 14.12, round 6), as in readWords.
    // Why: after `&>` bash still passes later words to the tool (Codex 14.12, round 7) — unsure.
    if (text.startsWith('&>', i)) {
      return null
    }
    if (i >= text.length || /[\n;&|#]/.test(text[i])) {
      return words
    }
    const word = GLUED_WORD.exec(text.slice(i))?.[0]
    if (!word) {
      return null
    }
    const unquoted = word.replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'|\\(.)/g, (_all, dq, sq, esc) =>
      dq !== undefined ? dq.replace(/\\(["\\$`])/g, '$1') : (sq ?? esc)
    )
    words.push({ text: unquoted, quote: '', at: i })
    i += word.length
  }
}

/** An scp or rsync call whose destination is a server and whose sources name a .env file. */
export function uploadsEnvFile(command: string): boolean {
  return [...command.matchAll(TRANSFER_CALL)].some((match) => {
    const tool = match[2]
    const from = (match.index ?? 0) + match[0].length
    // Why: the reader splits `My\ App` at the escaped space and gives up on a quote glued to a word
    // (`--include='.env*'`, Codex 14.12 round 6); plain glued pieces are read here instead.
    const escapes = /\\\s/.test(command.slice(match.index ?? 0).split(/[\n;|]/)[0])
    const words = (!escapes && readWords(command, from)) || readGluedWords(command, from)
    if (!words) {
      // Why: text the reader cannot be sure of holds when it names a .env at all.
      return /(?:^|[\s/'"=<>:])\.env/.test(command.slice(match.index ?? 0))
    }
    const operands: string[] = []
    const deletes =
      tool === 'rsync' && words.some(({ text }) => /^--del(?:ete(?:-\w+)*)?$/.test(text))
    for (let at = 0; at < words.length; at++) {
      const { text, redirect } = words[at]
      if (redirect) {
        continue
      }
      if (tool === 'rsync' && RSYNC_READ_ONLY.test(text)) {
        return false
      }
      // Why (Codex 14.12): `--include=.env` and `-f+ .env` carry their value in the same word.
      const attached = /^(--include|--exclude|--filter)=(.*)$/.exec(text) ?? /^(-f)(.+)$/.exec(text)
      const group = tool === 'rsync' && !attached ? shortGroup(text) : null
      if (group) {
        // Why (Codex 15.12): `-avf+ .env` and `-avf '+ .env'` group flags before the value option.
        if (group.flags.includes('n')) {
          return false
        }
        if (group.option) {
          const value = group.value || (words[++at]?.text ?? '')
          if (selectsEnvFile(group.option, value, deletes)) {
            operands.unshift('.env')
          }
        }
      } else if (tool === 'rsync' && attached) {
        if (selectsEnvFile(attached[1], attached[2], deletes)) {
          operands.unshift('.env')
        }
      } else if (TAKES_VALUE[tool].test(text)) {
        at++
        // Why: `--include .env --exclude '*'` picks the .env out of a directory upload.
        if (tool === 'rsync' && selectsEnvFile(text, words[at]?.text ?? '', deletes)) {
          operands.unshift('.env')
        }
      } else if (!text.startsWith('-')) {
        operands.push(text)
      }
    }
    return (
      operands.length >= 2 &&
      REMOTE_PATH.test(operands.at(-1) ?? '') &&
      operands.some((path) => ENV_FILE.test(path))
    )
  })
}
