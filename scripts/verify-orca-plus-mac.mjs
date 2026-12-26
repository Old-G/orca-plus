// Read-only: node scripts/verify-orca-plus-mac.mjs <full commit> [copy.app <fingerprint>]
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { isDirectInvocation } from '../config/scripts/tool-invocation/script-entry-detection.mjs'

const appName = 'Orca Plus'
const appId = 'com.oldg.orca-plus'
const installed = '/Applications/Orca Plus.app'

function check(ok, message) {
  if (!ok) {
    throw new Error(message)
  }
}

function builtApp(repo) {
  const dist = join(repo, 'dist')
  check(lstatSync(dist).isDirectory(), 'Expected a local dist directory')
  const apps = []
  for (const entry of readdirSync(dist, { withFileTypes: true })) {
    if (!entry.name.toLowerCase().startsWith('mac') || entry.isFile()) {
      continue
    }
    check(entry.isDirectory(), 'Unexpected link in dist/mac*')
    const dir = join(dist, entry.name)
    for (const name of readdirSync(dir)) {
      if (name.toLowerCase().endsWith('.app')) {
        apps.push(join(dir, name))
      }
    }
  }
  check(apps.length === 1, `Expected exactly one dist/mac*/*.app, found ${apps.length}`)
  return apps[0]
}

function bundleFile(app, ...parts) {
  const path = join(app, ...parts)
  check(
    realpathSync(path) === path && lstatSync(path).isFile(),
    `Missing or linked file in bundle: ${parts.join('/')}`
  )
  return path
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  check(result.status === 0, `${basename(command)} ${args[0]} failed`)
  return result
}

const mac = {
  architecture() {
    check(process.platform === 'darwin', 'Only macOS builds can be verified here')
    // Rosetta reports x64 even on an arm64 Mac.
    const cpu = spawnSync('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8' })
    return cpu.stdout?.trim() === '1' ? 'arm64' : process.arch
  },
  head(repo) {
    const changes = run('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=normal'])
    check(!changes.stdout, 'Expected a clean source checkout')
    return run('git', ['-C', repo, 'rev-parse', '--verify', 'HEAD']).stdout.trim()
  },
  plist(path) {
    return JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path]).stdout)
  },
  archs(path) {
    return run('/usr/bin/lipo', ['-archs', path]).stdout.trim()
  },
  signature(path) {
    return run('/usr/bin/codesign', ['--display', '--verbose=4', path]).stderr
  },
  certificate(path) {
    const dir = mkdtempSync(join(tmpdir(), 'orca-plus-signer-'))
    try {
      const prefix = join(dir, 'cert')
      run('/usr/bin/codesign', ['--display', `--extract-certificates=${prefix}`, path])
      // macOS certificate requirements use the leaf's SHA-1.
      return createHash('sha1')
        .update(readFileSync(`${prefix}0`))
        .digest('hex')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
  identity(name) {
    const certificates = run('/usr/bin/security', ['find-certificate', '-a', '-Z', '-c', name])
    const matches = new Set(
      [...certificates.stdout.matchAll(/^SHA-1 hash:\s*([a-f0-9]{40})\s*$/gim)].map((match) =>
        match[1].toLowerCase()
      )
    )
    check(matches.size === 1, 'Expected one matching public signing certificate')
    return [...matches][0]
  },
  verify(path, signer) {
    const trust = signer.adHoc
      ? ''
      : ` and certificate leaf = H"${signer.certificate}" and (anchor apple generic or anchor trusted)`
    const requirement = `=cdhash H"${signer.cdHash}"${trust}`
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', requirement, path])
  }
}

function signature(path, tools) {
  const details = tools.signature(path)
  const field = (key) => new RegExp(`^${key}=(.*)$`, 'm').exec(details)?.[1]
  const cdHash = field('CDHash')
  const team = field('TeamIdentifier')
  const authority = field('Authority')
  const adHoc = field('Signature') === 'adhoc'
  check(field('Identifier') === appId, 'Wrong signed bundle identifier')
  check(/^[0-9a-f]{40}$/.test(cdHash), 'Missing code signature hash')
  check(team === 'not set' || /^[A-Z0-9]{10}$/.test(team), 'Invalid signing team')
  check(adHoc ? !authority && team === 'not set' : !!authority, 'Invalid signing identity')
  const certificate = adHoc ? undefined : tools.certificate(path)
  check(adHoc || /^[0-9a-f]{40}$/.test(certificate), 'Invalid signing certificate')
  return { cdHash, team, authority, adHoc, certificate }
}

function checkSigner(candidate, current, configured, tools) {
  if (candidate.adHoc) {
    check(!current || current.adHoc, 'Cannot replace a signed app with an ad hoc build')
    check(!configured || configured === '-', 'Expected a certificate signature')
  } else if (configured) {
    // Verification-only hosts can pin the public leaf hash without a signing key.
    const pinned = /^[a-f0-9]{40}$/i.test(configured)
    check(
      pinned
        ? candidate.certificate === configured.toLowerCase()
        : candidate.authority === configured &&
            candidate.certificate === tools.identity(configured),
      'Signing identity differs from ORCA_PLUS_SIGN_IDENTITY'
    )
  } else if (current && !current.adHoc) {
    check(
      candidate.authority === current.authority &&
        candidate.team === current.team &&
        (current.team !== 'not set' || candidate.certificate === current.certificate),
      'Signing identity differs from the installed app'
    )
  }
}

export function verifyOrcaPlusMac({
  expectedCommit,
  copy,
  fingerprint,
  repo = resolve(import.meta.dirname, '..'),
  currentApp = installed,
  signingIdentity = process.env.ORCA_PLUS_SIGN_IDENTITY,
  expectedVersion = process.env.ORCA_LOCAL_BUILD_VERSION,
  tools = mac
}) {
  check(/^[0-9a-f]{40}$/.test(expectedCommit), 'Expected a full 40-character source commit')
  check(!copy || /^[0-9a-f]{64}$/.test(fingerprint), 'Expected a pinned bundle fingerprint')
  // After the swap, the pinned copy and its seal identify the install even if HEAD moves.
  const installedCopy = copy === currentApp
  if (!installedCopy) {
    check(tools.head(repo) === expectedCommit, 'Source HEAD differs from the pinned commit')
  }
  const app = copy ?? builtApp(repo)
  const arch = tools.architecture()
  check(arch === 'arm64' || arch === 'x64', 'Unsupported Mac architecture')
  if (!copy) {
    const dir = basename(dirname(app))
    check(dir === `mac-${arch}` || (dir === 'mac' && arch === 'x64'), 'Wrong dist directory')
  }
  check(basename(app) === `${appName}.app` && lstatSync(app).isDirectory(), 'Wrong app bundle')
  const root = realpathSync(app)
  const info = tools.plist(bundleFile(root, 'Contents', 'Info.plist'))
  const executable = bundleFile(root, 'Contents', 'MacOS', appName)
  const resource = (...parts) => bundleFile(root, 'Contents', 'Resources', ...parts)
  const build = JSON.parse(readFileSync(resource('orca-local-build.json'), 'utf8'))
  const cli = JSON.parse(readFileSync(resource('app.asar.unpacked', 'out', 'package.json'), 'utf8'))
  // Packaging leaves the sidecar out without failing when Rust cannot build it.
  for (const helper of ['orca-terminal-host', 'orca-sidecar']) {
    check((lstatSync(resource('bin', helper)).mode & 0o111) !== 0, `${helper} is not executable`)
  }
  const version = info.CFBundleShortVersionString
  check(info.CFBundleIdentifier === appId && build.appId === appId, 'Wrong application id')
  check(
    info.CFBundleName === appName &&
      info.CFBundleExecutable === appName &&
      info.CFBundleDisplayName === 'Orca+',
    'Wrong application name'
  )
  check(cli.name === 'orca-compiled-output' && cli.type === 'commonjs', 'Wrong CLI package')
  check(cli.commit === expectedCommit && build.commit === expectedCommit, 'Wrong source commit')
  check(
    /^\d+\.\d+\.\d+-plus\.\d{12}$/.test(version) &&
      cli.version === version &&
      build.version === version &&
      (!expectedVersion || version === expectedVersion),
    'Inconsistent Orca+ version'
  )
  check(
    build.platform === 'darwin' && build.architecture === arch,
    'Wrong platform or architecture'
  )
  check(build.buildId === `${version}-${expectedCommit}-${arch}`, 'Wrong local build id')
  check((lstatSync(executable).mode & 0o111) !== 0, 'App binary is not executable')
  check(
    tools.archs(executable) === (arch === 'x64' ? 'x86_64' : arch),
    'Wrong executable architecture'
  )

  const signer = signature(root, tools)
  let current
  let requiredIdentity = signingIdentity
  if (
    !installedCopy &&
    (signer.adHoc || !signingIdentity) &&
    lstatSync(currentApp, { throwIfNoEntry: false })
  ) {
    try {
      current = signature(currentApp, tools)
    } catch (error) {
      const info = lstatSync(join(currentApp, 'Contents', 'Info.plist'), { throwIfNoEntry: false })
      const binary = lstatSync(join(currentApp, 'Contents', 'MacOS', appName), {
        throwIfNoEntry: false
      })
      if (info?.isFile() && binary?.isFile() && binary.mode & 0o111) {
        throw error
      }
      // An interrupted copy cannot vouch for a new signer. Require the local keychain identity.
      requiredIdentity = 'Orca+ Local Signing'
    }
  }
  checkSigner(signer, current, requiredIdentity, tools)
  tools.verify(root, signer)
  // CDHash seals the signed resource manifest, even if a different build carries the same stamps.
  const seal = createHash('sha256').update(JSON.stringify({ signer, version, arch })).digest('hex')
  check(fingerprint === undefined || fingerprint === seal, 'The verified bundle changed')
  if (!installedCopy) {
    check(tools.head(repo) === cli.commit, 'Source HEAD changed during verification')
  }
  return { commit: cli.commit, version, seal, hasTeam: signer.team !== 'not set', app }
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  try {
    const [expectedCommit, copy, fingerprint, ...extra] = process.argv.slice(2)
    check(!extra.length && (!copy || fingerprint), 'Expected a source commit or a pinned copy')
    const result = verifyOrcaPlusMac({ expectedCommit, copy, fingerprint })
    console.log(
      result.commit,
      result.version,
      result.seal,
      result.hasTeam ? 'team' : 'no-team',
      result.app
    )
  } catch (error) {
    console.error(`verify-orca-plus-mac: ${error.message}`)
    process.exitCode = 1
  }
}
