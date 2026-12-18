import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  lstatSync,
  realpathSync,
  renameSync,
  rmSync
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { build } from 'esbuild'
import ts from 'typescript-api'
import { resolveBuildSourceCommit } from '../config/scripts/build-identity/build-source-commit.mjs'
import { isDirectInvocation } from '../config/scripts/tool-invocation/script-entry-detection.mjs'
import { verifyPackageCliBin } from '../config/scripts/cli-build/verify-cli-bin.mjs'

const root = dirname(import.meta.dirname)
const host = join(root, 'src/packages/process-host')
const occupied = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined
const workers = [
  'shared/remote-runtime/host-store/runtime-environment-store-worker-entry.js',
  'main/persistence/profile-state/backup/profile-state-backup-worker-entry.js'
]

function checkInputs(release) {
  if (process.cwd() !== root || process.versions.node.split('.')[0] !== '24') {
    throw new Error('Run from the project root with Node 24')
  }
  if ((process.env.ORCA_PLUS_TYPECHECK ?? '0') !== '0' || process.env.ORCA_CLI_BUILD_COMPILER) {
    throw new Error('The JavaScript-only build does not accept a type checker')
  }
  for (const dir of [
    host,
    join(root, 'node_modules'),
    ...(release ? [join(root, 'mobile/node_modules')] : [])
  ]) {
    if (realpathSync(dir) !== dir) {
      throw new Error(`Shared workspace directory: ${dir}`)
    }
  }
  for (const modules of release ? ['node_modules', 'mobile/node_modules'] : ['node_modules']) {
    if (realpathSync(join(modules, '@orca/process-host')) !== host) {
      throw new Error(`${modules} points to another workspace's process-host`)
    }
  }
  if (occupied('out') || occupied(join(host, 'dist'))) {
    throw new Error('Use a fresh worktree without out or process-host/dist')
  }
  const commit = resolveBuildSourceCommit()
  if (release) {
    if (
      process.env.ORCA_BUILD_COMMIT !== commit ||
      execFileSync('git', ['status', '--porcelain']).length
    ) {
      throw new Error('Release requires a clean checkout at the exact ORCA_BUILD_COMMIT')
    }
    if (occupied('dist') || !existsSync('scripts/verify-orca-plus-mac.mjs')) {
      throw new Error('Release requires a fresh dist and the Mac verification script')
    }
  }
  return commit
}

// Parse project roots and exclusions only. esbuild discovers runtime imports, including import('./x.js').
function projectRoots(config) {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    resolve(config),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(error) {
        throw new Error(String(error.messageText))
      }
    }
  )
  if (parsed.errors.length) {
    throw new Error(
      ts.formatDiagnostics(parsed.errors, {
        getCanonicalFileName: (name) => name,
        getCurrentDirectory: () => root,
        getNewLine: () => '\n'
      })
    )
  }
  return parsed.fileNames.filter(
    (file) =>
      !file.endsWith('.d.ts') && !file.includes('/__fixtures__/') && !file.includes('/fixtures/')
  )
}

const common = { platform: 'node', logLevel: 'error', target: 'node24' }

export async function emitJavaScript(config, src, outdir) {
  const roots = projectRoots(config)
  const { metafile } = await build({
    ...common,
    stdin: {
      resolveDir: root,
      contents: roots.map((file) => `import ${JSON.stringify(file)}`).join('\n')
    },
    bundle: true,
    treeShaking: false,
    packages: 'external',
    write: false,
    metafile: true,
    format: 'esm'
  })
  const entryPoints = []
  for (const name of Object.keys(metafile.inputs)) {
    if (name === '<stdin>') {
      continue
    }
    const file = realpathSync(name)
    if (
      !file.startsWith(src + sep) ||
      /\.(test|spec)\.tsx?$|\/(?:__fixtures__|fixtures)\//.test(file)
    ) {
      throw new Error(`Unexpected runtime input: ${name}`)
    }
    if (file.endsWith('.json')) {
      const target = join(outdir, relative(src, file))
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(file, target)
    } else {
      entryPoints.push(file)
    }
  }
  await build({ ...common, entryPoints, outbase: src, outdir, format: 'cjs', bundle: false })
  console.log(`[plus-js] ${entryPoints.length} modules from ${config}`)
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length && (args.length !== 1 || args[0] !== '--release')) {
    throw new Error('Expected --release or no arguments')
  }
  const commit = checkInputs(args.length > 0)
  process.env.ORCA_PLUS_JS_ONLY = '1'
  const { publishPackageDist } = await import('../src/packages/process-host/scripts/build-dist.mjs')
  await publishPackageDist(host, (dir, stage) =>
    emitJavaScript(join(dir, 'tsconfig.json'), join(dir, 'src'), stage)
  )
  const temp = mkdtempSync(join(root, '.plus-js-'))
  try {
    await emitJavaScript('config/tsconfig.build.cli.json', join(root, 'src'), temp)
    for (const worker of workers) {
      if (!existsSync(join(temp, worker))) {
        throw new Error(`Missing worker: ${worker}`)
      }
    }
    renameSync(temp, 'out')
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  verifyPackageCliBin({
    projectDir: root,
    fixExecutable: true,
    fixPackageJson: true,
    sourceCommit: commit
  })
  const home = mkdtempSync(join(root, 'out', '.verify-home-'))
  try {
    execFileSync(
      process.execPath,
      ['config/scripts/runtime-verification/skills-cli/verify-skills-cli-runtime.cjs', 'out'],
      {
        stdio: 'inherit',
        env: {
          PATH: process.env.PATH,
          HOME: home,
          ORCA_PLUS_JS_ONLY: '1',
          ORCA_BACKGROUND_LAUNCH: '1'
        }
      }
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
  console.log(`[plus-js] Verified CLI and process-host at ${commit}`)
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  await main()
}
