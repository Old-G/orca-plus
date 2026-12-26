import assert from 'node:assert/strict'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test as vitest } from 'vitest'
import { verifyOrcaPlusMac } from '../../scripts/verify-orca-plus-mac.mjs'

// The fixture relies on POSIX executable bits and symlinks.
const test = vitest.skipIf(process.platform === 'win32')
const commit = '1'.repeat(40)
const version = '1.4.220-plus.202612031105'
const signed = [
  'Identifier=com.oldg.orca-plus',
  `CDHash=${'a'.repeat(40)}`,
  'TeamIdentifier=AAAAAAAAAA',
  'Authority=Test developer',
  'Authority=Test issuer'
].join('\n')

function fixture(t) {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'verify orca plus-')))
  t.onTestFinished(() => rmSync(repo, { recursive: true, force: true }))
  const app = join(repo, 'dist', 'mac-arm64', 'Orca Plus.app')
  const currentApp = join(repo, 'installed', 'Orca Plus.app')
  const contents = join(app, 'Contents')
  const resources = join(contents, 'Resources')
  mkdirSync(join(contents, 'MacOS'), { recursive: true })
  mkdirSync(join(resources, 'app.asar.unpacked', 'out'), { recursive: true })
  mkdirSync(currentApp, { recursive: true })
  mkdirSync(join(resources, 'bin'))
  for (const helper of ['orca-terminal-host', 'orca-sidecar']) {
    writeFileSync(join(resources, 'bin', helper), '', { mode: 0o755 })
  }
  const executable = join(contents, 'MacOS', 'Orca Plus')
  writeFileSync(executable, 'arm64', { mode: 0o755 })
  const info = join(contents, 'Info.plist')
  const build = join(resources, 'orca-local-build.json')
  const cli = join(resources, 'app.asar.unpacked', 'out', 'package.json')
  writeFileSync(
    info,
    JSON.stringify({
      CFBundleName: 'Orca Plus',
      CFBundleExecutable: 'Orca Plus',
      CFBundleDisplayName: 'Orca+',
      CFBundleIdentifier: 'com.oldg.orca-plus',
      CFBundleShortVersionString: version
    })
  )
  writeFileSync(
    build,
    JSON.stringify({
      commit,
      version,
      architecture: 'arm64',
      platform: 'darwin',
      appId: 'com.oldg.orca-plus',
      buildId: `${version}-${commit}-arm64`
    })
  )
  writeFileSync(
    cli,
    JSON.stringify({ name: 'orca-compiled-output', type: 'commonjs', version, commit })
  )
  const tools = {
    architecture: () => 'arm64',
    head: () => commit,
    plist: (file) => JSON.parse(readFileSync(file, 'utf8')),
    archs: (file) => readFileSync(file, 'utf8'),
    signature: () => signed,
    certificate: () => 'b'.repeat(40),
    identity: () => 'b'.repeat(40),
    verify: () => {}
  }
  function verify(options = {}) {
    return verifyOrcaPlusMac({
      repo,
      tools,
      currentApp,
      expectedCommit: commit,
      signingIdentity: '',
      expectedVersion: '',
      ...options
    })
  }
  return { repo, app, currentApp, executable, info, build, cli, tools, verify }
}

test('rejects multiple bundles, stale output directories, and other product names', (t) => {
  const { repo, app, verify } = fixture(t)
  const other = join(repo, 'dist', 'mac', 'Orca Plus.app')
  mkdirSync(other, { recursive: true })
  assert.throws(verify, /found 2/)
  rmSync(other, { recursive: true })
  renameSync(app, join(repo, 'dist', 'mac-arm64', 'Orca.app'))
  assert.throws(verify, /Wrong app bundle/)
  renameSync(join(repo, 'dist', 'mac-arm64'), join(repo, 'dist', 'mac-old'))
  assert.throws(verify, /Wrong dist directory/)
})

test('rejects a bundle packed without the Rust sidecar', (t) => {
  const { app, verify } = fixture(t)
  verify()
  rmSync(join(app, 'Contents', 'Resources', 'bin', 'orca-sidecar'))
  assert.throws(verify, /orca-sidecar/)
})

test('requires two real, in-bundle source stamps', (t) => {
  const { repo, cli, build, verify } = fixture(t)
  const outside = join(repo, 'external.json')
  renameSync(cli, outside)
  assert.throws(verify, /ENOENT/)
  symlinkSync(outside, cli)
  assert.throws(verify, /linked file/)
  rmSync(cli)
  renameSync(outside, cli)
  rmSync(build)
  assert.throws(verify, /ENOENT/)
})

test('requires an exact full revision even if the checkout moves during verification', (t) => {
  const { tools, verify } = fixture(t)
  assert.throws(() => verify({ expectedCommit: commit.slice(0, 12) }), /full 40-character/)
  assert.throws(() => verify({ expectedCommit: '0'.repeat(40) }), /HEAD differs/)
  tools.verify = () => {
    tools.head = () => '2'.repeat(40)
  }
  assert.throws(verify, /HEAD changed/)
})

test('rejects conflicting or truncated identifiers in each source of metadata', (t) => {
  const { cli, build, info, executable, verify } = fixture(t)
  for (const [file, fields, error] of [
    [cli, { commit: commit.slice(0, 12) }, /source commit/],
    [build, { commit: commit.slice(0, 12) }, /source commit/],
    [cli, { commit: '2'.repeat(40) }, /source commit/],
    [build, { commit: '2'.repeat(40) }, /source commit/],
    [cli, { name: 'orca' }, /CLI package/],
    [info, { CFBundleName: 'Orca' }, /application name/],
    [info, { CFBundleExecutable: 'Other' }, /application name/],
    [info, { CFBundleIdentifier: 'com.stablyai.orca' }, /application id/],
    [build, { appId: 'com.stablyai.orca' }, /application id/],
    [build, { platform: 'linux' }, /platform/],
    [build, { architecture: 'x64' }, /architecture/],
    [info, { CFBundleShortVersionString: '1.4.222-plus.202612051105' }, /version/],
    [build, { version: '1.4.222' }, /version/],
    [cli, { version: '1.4.222' }, /version/],
    [build, { buildId: 'stale' }, /build id/]
  ]) {
    const original = readFileSync(file, 'utf8')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(original), ...fields }))
    assert.throws(verify, error, JSON.stringify(fields))
    writeFileSync(file, original)
  }
  assert.throws(() => verify({ expectedVersion: '1.4.222-plus.202612051105' }), /version/)
  writeFileSync(executable, 'x86_64')
  assert.throws(verify, /executable architecture/)
})

test('a copied or installed app must retain the original seal, even with matching stamps', (t) => {
  const { app, repo, currentApp, tools, verify } = fixture(t)
  const result = verify()
  assert.equal(result.app, app)
  assert.equal(result.commit, commit)
  assert.equal(result.version, version)
  const copy = join(repo, 'new', 'Orca Plus.app')
  cpSync(app, copy, { recursive: true })
  const fingerprint = result.seal
  assert.equal(verify({ copy, fingerprint }).seal, fingerprint)
  tools.signature = (path) =>
    path === copy ? signed.replace('a'.repeat(40), 'b'.repeat(40)) : signed
  assert.throws(() => verify({ copy, fingerprint }), /bundle changed/)
  rmSync(currentApp, { recursive: true })
  renameSync(copy, currentApp)
  tools.head = () => '2'.repeat(40)
  assert.throws(() => verify({ copy: currentApp }), /pinned bundle fingerprint/)
  assert.equal(verify({ copy: currentApp, fingerprint }).commit, commit)
  tools.signature = () => signed.replace('a'.repeat(40), 'c'.repeat(40))
  assert.throws(() => verify({ copy: currentApp, fingerprint }), /bundle changed/)
  tools.signature = () => signed
  tools.verify = () => {
    throw new Error('damaged resource')
  }
  assert.throws(() => verify({ copy: currentApp, fingerprint }), /damaged resource/)
})

test('only the installed or explicitly configured signer may replace a signed app', (t) => {
  const { tools, currentApp, verify } = fixture(t)
  let candidate = signed.replace('Test developer', 'Other developer')
  tools.signature = (path) => (path === currentApp ? signed : candidate)
  assert.throws(verify, /installed app/)
  assert.equal(verify({ signingIdentity: 'Other developer' }).hasTeam, true)
  assert.throws(() => verify({ signingIdentity: 'Test developer' }), /ORCA_PLUS_SIGN_IDENTITY/)
  candidate = signed.replace('AAAAAAAAAA', 'BBBBBBBBBB')
  assert.throws(verify, /installed app/)
  candidate = signed.replace('com.oldg.orca-plus', 'com.stablyai.orca')
  assert.throws(verify, /signed bundle identifier/)
  candidate = signed.replace('CDHash=', 'missing=')
  assert.throws(verify, /signature hash/)
  candidate = signed
    .replace('AAAAAAAAAA', 'not set')
    .replace(/Authority=[\s\S]*/, 'Signature=adhoc')
  assert.throws(verify, /signed app with an ad hoc/)
  assert.throws(() => verify({ signingIdentity: '-' }), /signed app with an ad hoc/)
  rmSync(currentApp, { recursive: true })
  assert.equal(verify({ signingIdentity: '-' }).hasTeam, false)
})

test('a matching name cannot replace a teamless signing certificate', (t) => {
  const { tools, currentApp, verify } = fixture(t)
  tools.signature = () => signed.replace('AAAAAAAAAA', 'not set')
  const { seal } = verify()
  tools.certificate = (app) => (app === currentApp ? 'b' : 'c').repeat(40)
  assert.throws(verify, /installed app/)
  assert.throws(() => verify({ signingIdentity: 'Test developer' }), /ORCA_PLUS_SIGN_IDENTITY/)
  tools.identity = () => 'c'.repeat(40)
  assert.notEqual(verify({ signingIdentity: 'Test developer' }).seal, seal)
  tools.identity = () => {
    throw new Error('no local key')
  }
  assert.equal(verify({ signingIdentity: 'C'.repeat(40) }).commit, commit)
  assert.throws(() => verify({ signingIdentity: 'b'.repeat(40) }), /ORCA_PLUS_SIGN_IDENTITY/)
})

test('an interrupted install requires a trusted local or explicitly chosen signer', (t) => {
  const { tools, currentApp, verify } = fixture(t)
  let candidate = signed
  tools.signature = (app) => {
    if (app === currentApp) {
      throw new Error('unreadable signature')
    }
    return candidate
  }
  assert.throws(verify, /ORCA_PLUS_SIGN_IDENTITY/)
  assert.equal(verify({ signingIdentity: 'Test developer' }).commit, commit)
  candidate = signed
    .replace('Test developer', 'Orca+ Local Signing')
    .replace('AAAAAAAAAA', 'not set')
  assert.equal(verify().commit, commit)
  tools.identity = () => 'd'.repeat(40)
  assert.throws(verify, /ORCA_PLUS_SIGN_IDENTITY/)
  mkdirSync(join(currentApp, 'Contents', 'MacOS'), { recursive: true })
  writeFileSync(join(currentApp, 'Contents', 'Info.plist'), '{}')
  writeFileSync(join(currentApp, 'Contents', 'MacOS', 'Orca Plus'), 'arm64', { mode: 0o755 })
  assert.throws(verify, /unreadable signature/)
})
