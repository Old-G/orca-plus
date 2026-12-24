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

/** A client's key names its chat; which room that chat is in, only the base says. */
export function chatKey(secret: string, chat: string): string {
  const name = Buffer.from(chat, 'utf8').toString('base64url')
  return `${name}.${createHmac('sha256', secret).update(chat).digest('base64url')}`
}

/** The chat this key was made for; null when we did not make it. */
export function chatOfKey(secret: string, key: string): string | null {
  const chat = Buffer.from(key.split('.')[0] ?? '', 'base64url').toString('utf8')
  const [given, right] = [Buffer.from(key), Buffer.from(chatKey(secret, chat))]
  return chat !== '' && given.length === right.length && timingSafeEqual(given, right) ? chat : null
}

/** Shows a caller that this server holds the secret, before the caller gives it a key. */
export const serverProof = (secret: string, nonce: string): string =>
  createHmac('sha256', secret).update(`server\n${nonce}`).digest('base64url')
