// Custom build (secret-put, C6): writes one `NAME=value` line into a project's `.env`. A `.env` that
// is a link (worktrees link the main checkout's) is written at its target, so the link stays. The
// file is replaced atomically and left at mode 600. No error here ever quotes the value.
import { randomBytes } from 'node:crypto'
import {
  lstat,
  readFile,
  readlink,
  realpath,
  rename,
  unlink,
  writeFile,
  chmod
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const SECRET_FILE_MODE = 0o600

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

/** The file a write to `<project>/.env` lands in: the link's target when `.env` is a link. */
export async function resolveEnvTarget(projectPath: string): Promise<string> {
  const envPath = join(projectPath, '.env')
  const stat = await lstat(envPath).catch((error: unknown) => {
    if (isMissing(error)) {
      return null
    }
    throw error
  })
  if (!stat?.isSymbolicLink()) {
    return envPath
  }
  try {
    return await realpath(envPath)
  } catch (error) {
    if (!isMissing(error)) {
      throw error
    }
    // Why: a dangling link still names where the file belongs; create it there, keep the link.
    return resolve(dirname(envPath), await readlink(envPath))
  }
}

function linePattern(name: string): RegExp {
  // Why: SECRET_NAME_PATTERN allows only [A-Za-z0-9_], so the name needs no escaping.
  return new RegExp(`^(\\s*(?:export\\s+)?)${name}\\s*=`)
}

export function envHasName(text: string, name: string): boolean {
  const pattern = linePattern(name)
  return text.split('\n').some((line) => pattern.test(line))
}

/** dotenv, docker compose and shells read these the same way. */
export function formatEnvValue(value: string): string {
  if (/^[A-Za-z0-9_\-./:@+,=%]*$/.test(value)) {
    return value
  }
  if (!value.includes("'")) {
    return `'${value}'`
  }
  return `"${value.replace(/[\\"$`]/g, (char) => `\\${char}`)}"`
}

/** Every line of `name` gets the new value (some readers take the first, some the last). */
export function upsertEnvLine(
  text: string,
  name: string,
  value: string
): { text: string; replaced: boolean } {
  const pattern = linePattern(name)
  const formatted = formatEnvValue(value)
  let replaced = false
  const lines = text.split('\n').map((line) => {
    const match = pattern.exec(line)
    if (!match) {
      return line
    }
    replaced = true
    return `${match[1]}${name}=${formatted}`
  })
  if (replaced) {
    return { text: lines.join('\n'), replaced }
  }
  const head = text.length === 0 || text.endsWith('\n') ? text : `${text}\n`
  return { text: `${head}${name}=${formatted}\n`, replaced }
}

export async function readEnvText(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isMissing(error)) {
      return ''
    }
    throw error
  }
}

// Why: read-modify-write per file runs one at a time; two answers for one `.env` would otherwise
// both read the old text and the later rename would drop the earlier secret.
const writesInFlight = new Map<string, Promise<unknown>>()

/** Writes the line through a private temp file next to the target, then renames it into place. */
export function writeEnvSecret(
  path: string,
  name: string,
  value: string
): Promise<{ replaced: boolean }> {
  const before = writesInFlight.get(path) ?? Promise.resolve()
  const run = before.catch(() => undefined).then(() => writeEnvSecretNow(path, name, value))
  writesInFlight.set(path, run)
  void run
    .finally(() => {
      if (writesInFlight.get(path) === run) {
        writesInFlight.delete(path)
      }
    })
    .catch(() => undefined)
  return run
}

async function writeEnvSecretNow(
  path: string,
  name: string,
  value: string
): Promise<{ replaced: boolean }> {
  const next = upsertEnvLine(await readEnvText(path), name, value)
  const temp = join(dirname(path), `.env.orca-secret-${randomBytes(6).toString('hex')}.tmp`)
  try {
    // Why: `wx` + 600 from the first byte — the value is never readable by others, even briefly.
    await writeFile(temp, next.text, { encoding: 'utf8', mode: SECRET_FILE_MODE, flag: 'wx' })
    await chmod(temp, SECRET_FILE_MODE)
    await rename(temp, path)
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }
  return { replaced: next.replaced }
}
