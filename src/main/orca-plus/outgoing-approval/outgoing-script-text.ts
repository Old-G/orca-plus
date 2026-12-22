// Custom build (approve-short-list, lead 22.12): reads a script a command feeds to a server, so the gate can
// judge its text before the command runs.
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'

// Why so short: the gate answers on the main process, and a longer script is not read by a person either.
const MAX_SCRIPT_BYTES = 64 * 1024

/** Null when it is not a plain text file of a modest size that this machine can read. */
export function scriptTextAt(cwd: string | null, path: string): string | null {
  const named = path.replace(/^~(?=\/|$)/, homedir())
  if (!isAbsolute(named) && !cwd) {
    return null
  }
  const file = isAbsolute(named) ? named : resolve(cwd ?? '', named)
  try {
    const info = statSync(file)
    if (!info.isFile() || info.size > MAX_SCRIPT_BYTES) {
      return null
    }
    const text = readFileSync(file, 'utf8')
    return /[\0\uFFFD]/.test(text) ? null : text
  } catch {
    return null
  }
}
