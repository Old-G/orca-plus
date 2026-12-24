import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import type { SendFile } from './fake-sender'
import type { SendCall } from './send-request'

// Why a cap: the bytes are held until they leave, and OGE stops itself at 200 MB.
const MAX_TOTAL_BYTES = 25 * 1024 * 1024

function strings(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  return value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []
}

function at(cwd: string | null, path: string): string | null {
  const named = path.replace(/^file:\/\//, '').replace(/^~(?=\/|$)/, homedir())
  return isAbsolute(named) ? named : cwd && resolve(cwd, named)
}

const SPLITS = [/["']/, /[\s"'`=;|&<>()]+/, /[\s"'`=;|&<>()@]+/]

function isFile(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false
  } catch (error) {
    // Why: a whole message is tried as a path too, and it is longer than any name may be.
    if (
      ['ENAMETOOLONG', 'ERR_INVALID_ARG_VALUE'].includes((error as NodeJS.ErrnoException).code!)
    ) {
      return false
    }
    throw error
  }
}

/** Files the call only names: `--data @body.json`, `file_path: "/Users/me/report.pdf"`. */
function namedFiles(call: SendCall): string[] {
  const texts = strings(call.toolInput)
  const words =
    call.toolName === 'Bash'
      ? texts.flatMap((text) => SPLITS.flatMap((split) => text.split(split)))
      : texts.filter((text) => /^(?:\/|~\/|file:\/\/)/.test(text))
  return [...new Set(words)]
    .map((word) => at(call.cwd, word))
    .filter((path) => path !== null)
    .filter(isFile)
}

/** Why not by path: a pipe would hold the whole process, and the path may change between two looks. */
function readRegularFile(path: string, maxBytes: number): Buffer {
  const file = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = fstatSync(file)
    if (!stat.isFile()) {
      throw new Error('an attachment is not a regular file')
    }
    if (stat.size > maxBytes) {
      throw new Error('the files are over 25 MB')
    }
    const content = readFileSync(file)
    if (content.length !== stat.size) {
      throw new Error('a file is still being written')
    }
    return content
  } finally {
    closeSync(file)
  }
}

/** Every file that leaves with the call, read whole. Throws when one cannot be read. */
export function readSendFiles(call: SendCall, withNamed: boolean): SendFile[] {
  const attached = call.attachments.map((path) => {
    const file = at(call.cwd, path)
    if (!file) {
      throw new Error('an attachment has no full path')
    }
    return file
  })
  let left = MAX_TOTAL_BYTES
  return [...new Set([...attached, ...(withNamed ? namedFiles(call) : [])])].sort().map((path) => {
    const content = readRegularFile(path, left)
    left -= content.length
    return { path, sha256: createHash('sha256').update(content).digest('hex'), content }
  })
}
