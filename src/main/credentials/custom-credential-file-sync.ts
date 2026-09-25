// Custom build (clickup-core, slack-core, hq-slack-reader): upstream's credential file I/O went async
// and ordered per file (#44661). Our ClickUp and Slack stores keep a synchronous status read, and
// remove their files in each file's write order so a write still in flight cannot land after a delete.
import { statSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import type { IntegrationCredentialService } from '../../shared/secure-storage/integration-credential-errors'
import { inCredentialFileOrder } from './credential-file-io'
import { CredentialDecryptionError } from './integration-credential-file'
import { isSecretUnavailableError } from './protected-secret-async-cache'

/** An empty file means no saved credential, as upstream's async credentialFileHasContent says. */
export function credentialFileHasContentSync(path: string): boolean {
  try {
    return statSync(path).size > 0
  } catch {
    return false
  }
}

export async function removeCredentialFilesInOrder(paths: readonly string[]): Promise<void> {
  for (const path of paths) {
    await inCredentialFileOrder(path, async () => {
      try {
        await unlink(path)
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          throw error
        }
      }
    })
  }
}

/** Upstream's readStoredCredentialToken went async (#61528: decryptStringAsync where the host has
 *  it). Our ClickUp, Slack, Gmail and workspace-key reads stay synchronous: they run in Electron
 *  main (the default ORCA_DESKTOP_CORE_OWNER), where decryptString is the unseal upstream falls back to.
 *  Same answers as upstream: an empty file is null, undecryptable ciphertext throws
 *  CredentialDecryptionError, a locked keychain rethrows. */
export function readStoredCredentialTokenSync(
  service: IntegrationCredentialService,
  raw: Buffer
): string | null {
  if (raw.length === 0) {
    return null
  }
  const store = getSecretStore()
  if (store.isEncryptionAvailable('electron-sync')) {
    try {
      return usableToken(store.decryptString(raw))
    } catch (error) {
      if (isSecretUnavailableError(error)) {
        throw error
      }
      return readPlaintextLegacyCredential(service, raw)
    }
  }
  return readPlaintextLegacyCredential(service, raw)
}

function readPlaintextLegacyCredential(
  service: IntegrationCredentialService,
  raw: Buffer
): string | null {
  let plaintext: string
  try {
    plaintext = new TextDecoder('utf-8', { fatal: true }).decode(raw)
  } catch {
    throw new CredentialDecryptionError(service)
  }
  // Legacy plaintext is printable UTF-8; reject ciphertext masquerading as an auth-header value.
  for (let index = 0; index < plaintext.length; index += 1) {
    const code = plaintext.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) {
      throw new CredentialDecryptionError(service)
    }
  }
  return usableToken(plaintext)
}

function usableToken(token: string): string | null {
  return token.length > 0 ? token : null
}
