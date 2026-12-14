// Custom build (prod-write, Codex 13.12): a .env uploaded to a server is a server config write.
import { readWords } from './outgoing-shell-words'

// Why `*` (Codex 14.12): Next.js and Vite keep production overrides in `.env.production.local`.
export const ENV_FILE = /(?:^|[\s/'"=<>:])\.env(?:\.[\w-]+)*(?=$|[\s'";|&)<>])/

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
const RSYNC_READ_ONLY = /^(?:--dry-run|--list-only|-[a-zA-Z]*n[a-zA-Z]*)$/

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
  if (!/\.env\b/.test(value) || !/^(?:--include|--exclude|--filter|-f)$/.test(option)) {
    return false
  }
  return (
    deletes || option === '--include' || (option !== '--exclude' && !KEEPS_BACK_RULE.test(value))
  )
}

/** An scp or rsync call whose destination is a server and whose sources name a .env file. */
export function uploadsEnvFile(command: string): boolean {
  return [...command.matchAll(TRANSFER_CALL)].some((match) => {
    const tool = match[2]
    const words = readWords(command, (match.index ?? 0) + match[0].length)
    // Why: the reader splits `My\ App` at the escaped space, so such text is judged as unsure.
    if (!words || /\\\s/.test(command.slice(match.index ?? 0).split(/[\n;|]/)[0])) {
      // Why: text the reader cannot be sure of holds when it names a .env at all.
      return ENV_FILE.test(command.slice(match.index ?? 0))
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
      if (tool === 'rsync' && attached) {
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
