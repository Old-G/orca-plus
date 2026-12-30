import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { loadWindowsNativeRegistry } from '../../windows/windows-native-registry'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { claudeManagedSettingsDir, claudeManagedSettingsFile } from './claude-managed-settings-file'
import {
  claudeMacOsPolicyPlists,
  MAX_CLAUDE_POLICY_BYTES,
  readClaudeMacOsPolicyPlist,
  readClaudeWindowsPolicyValues
} from './claude-os-policy-settings'

type SettingsTest = (json: string) => boolean

async function absentAsNull<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/** A Claude settings file's text; null when absent. Throws when it exists but cannot be read. */
export async function readClaudeSettingsText(file: string): Promise<string | null> {
  if (
    process.platform === 'win32' &&
    (parseWslUncPath(file) || (await blockedWslDistroForPath(file)))
  ) {
    throw new Error(`Claude settings are inside WSL: ${file}`)
  }
  const read = await absentAsNull(
    readNodeFileWithinLimit(file, MAX_CLAUDE_POLICY_BYTES, { regularFileOnly: true })
  )
  return read && read.buffer.toString('utf8')
}

export async function claudeSettingsFileMatches(
  file: string,
  matches: SettingsTest
): Promise<boolean> {
  const text = await readClaudeSettingsText(file)
  return text !== null && matches(text)
}

async function managedFileTexts(env: NodeJS.ProcessEnv): Promise<string[]> {
  const dropInDir = join(claudeManagedSettingsDir(env), 'managed-settings.d')
  const dropIns = (await absentAsNull(readdir(dropInDir))) ?? []
  const files = dropIns
    .filter((name) => name.endsWith('.json'))
    .map((name) => join(dropInDir, name))
  const texts = await Promise.all(
    [claudeManagedSettingsFile(env), ...files].map(readClaudeSettingsText)
  )
  return texts.filter((text) => text !== null)
}

async function osPolicyTexts(): Promise<string[]> {
  if (process.platform === 'darwin') {
    const profiles = await Promise.all(claudeMacOsPolicyPlists().map(readClaudeMacOsPolicyPlist))
    return profiles.filter((json) => json !== null)
  }
  if (process.platform !== 'win32') {
    return []
  }
  const registry = loadWindowsNativeRegistry()
  return [registry.HK.LM, registry.HK.CU]
    .flatMap((root) => readClaudeWindowsPolicyValues(registry, root))
    .map((value) => z.string().parse(value))
}

/** The settings text of every administrator source on this machine. Throws when one cannot be read. */
export async function readClaudeManagedPolicyTexts(
  env: NodeJS.ProcessEnv = process.env
): Promise<string[]> {
  return (await Promise.all([managedFileTexts(env), osPolicyTexts()])).flat()
}

/** Whether any administrator source on this machine matches. Throws when one cannot be read. */
export async function claudeManagedPolicyMatches(
  matches: SettingsTest,
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  return (await readClaudeManagedPolicyTexts(env)).some(matches)
}
