import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const SECRET_FILE = 'serve.secret'

/** The secret of this Mac, made on the first call; only its owner may read the file. */
export function serveSecret(home: string): string {
  const path = join(home, SECRET_FILE)
  try {
    writeFileSync(path, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error
    }
    chmodSync(path, 0o600)
  }
  const secret = readFileSync(path, 'utf8').trim()
  if (secret.length < 64) {
    throw new Error(`oge: ${path} is not a secret; remove it and try again`)
  }
  return secret
}

/** A client's key names its room, so a client cannot ask for another one. */
export function roomToken(secret: string, room: string): string {
  const name = Buffer.from(room, 'utf8').toString('base64url')
  return `${name}.${createHmac('sha256', secret).update(room).digest('base64url')}`
}

/** The room this key was made for; null when we did not make it. */
export function roomOfToken(secret: string, token: string): string | null {
  const room = Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8')
  const [given, right] = [Buffer.from(token), Buffer.from(roomToken(secret, room))]
  return room !== '' && given.length === right.length && timingSafeEqual(given, right) ? room : null
}
