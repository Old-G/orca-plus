import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { transferStagedClaudeCredentials } from '../sign-in/claude-reauth-credentials'
import {
  readActiveClaudeKeychainCredentialsStrict,
  readClaudeKeychainCredentialsAllSpellings
} from './keychain'
import {
  deleteActiveClaudeKeychainCredentials,
  writeActiveClaudeKeychainCredentials
} from './keychain-mutations'

const keychainTest = it.runIf(
  process.platform === 'darwin' && process.env.ORCA_TEST_TEMP_KEYCHAIN === '1'
)

keychainTest(
  'round-trips a large Claude login through the same Keychain item across re-auth and rollback',
  async () => {
    const dir = `/tmp/orca-${randomUUID()}`
    const account = `orca-${randomUUID()}`
    const login = (token: string) =>
      JSON.stringify({
        claudeAiOauth: { accessToken: token },
        mcpOAuth: { s: { token: 'x'.repeat(6900) } }
      })
    const old = login('old')
    const fresh = login('new')
    vi.stubEnv('USER', account)
    try {
      const small = JSON.stringify({ claudeAiOauth: { accessToken: 'short' } })
      for (const value of [small, fresh, small, null, old, fresh, old, small]) {
        await (value
          ? writeActiveClaudeKeychainCredentials(dir, value)
          : deleteActiveClaudeKeychainCredentials(dir))
        expect(await readActiveClaudeKeychainCredentialsStrict(dir)).toBe(value)
      }
    } finally {
      await deleteActiveClaudeKeychainCredentials(dir).finally(() => vi.unstubAllEnvs())
    }
  }
)

keychainTest(
  'reauth migrates a home alias’s MCP token and rollback restores its exact location',
  async () => {
    const folder = (id: string) => {
      const dir = join(homedir(), id)
      return { configDir: dir, readPath: dir }
    }
    const id = randomUUID()
    const alias = `$HOME/${id}`
    const target = folder(id)
    const staging = folder(randomUUID())
    const mcpOAuth = { integration: { token: 'x'.repeat(6900) } }
    const original = JSON.stringify({ claudeAiOauth: { accessToken: 'old' }, mcpOAuth })
    const fresh = JSON.stringify({ claudeAiOauth: { accessToken: 'new' } })
    await writeActiveClaudeKeychainCredentials(alias, original)
    await writeActiveClaudeKeychainCredentials(staging.configDir, fresh)
    const rollback = await transferStagedClaudeCredentials(staging, target, null, true)
    expect(await readActiveClaudeKeychainCredentialsStrict(target.configDir)).toBe(
      JSON.stringify({ claudeAiOauth: { accessToken: 'new' }, mcpOAuth })
    )
    expect(await readActiveClaudeKeychainCredentialsStrict(alias)).toBeNull()
    await rollback()
    expect(await readActiveClaudeKeychainCredentialsStrict(target.configDir)).toBeNull()
    expect(await readActiveClaudeKeychainCredentialsStrict(alias)).toBe(original)
  }
)

keychainTest('re-auth keeps 10 KB of MCP logins and rollback restores the old login', async () => {
  const folder = () => {
    const dir = `/tmp/orca-${randomUUID()}`
    return { configDir: dir, readPath: dir }
  }
  const [target, staging] = [folder(), folder()]
  const mcpOAuth = Object.fromEntries(
    Array.from({ length: 10 }, (_, i) => [`server-${i}`, { token: `é${i}`.padEnd(1000, 'x') }])
  )
  const original = JSON.stringify({ claudeAiOauth: { accessToken: 'old' }, mcpOAuth })
  vi.stubEnv('USER', `orca-${randomUUID()}`)
  try {
    await writeActiveClaudeKeychainCredentials(target.configDir, original)
    await writeActiveClaudeKeychainCredentials(
      staging.configDir,
      JSON.stringify({ claudeAiOauth: { accessToken: 'new' } })
    )
    const rollback = await transferStagedClaudeCredentials(staging, target, null, true)
    const read = async () =>
      JSON.parse((await readClaudeKeychainCredentialsAllSpellings(target.configDir)) ?? 'null')
    expect(await read()).toEqual({ claudeAiOauth: { accessToken: 'new' }, mcpOAuth })
    await rollback()
    expect(await read()).toEqual(JSON.parse(original))
  } finally {
    await deleteActiveClaudeKeychainCredentials(target.configDir)
    await deleteActiveClaudeKeychainCredentials(staging.configDir)
    vi.unstubAllEnvs()
  }
})
