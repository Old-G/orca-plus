// Builds OGE into one file: node scripts/oge/build.mjs <outfile> [version]
import { resolve } from 'node:path'
import { build } from 'esbuild'

const root = resolve(import.meta.dirname, '../..')

export function buildOge(outfile, version = 'dev') {
  return build({
    absWorkingDir: root,
    entryPoints: ['src/oge/run/oge-cli.ts'],
    outfile: resolve(outfile),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    metafile: true,
    logLevel: 'error',
    define: { __OGE_VERSION__: JSON.stringify(version) }
  })
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [outfile, version] = process.argv.slice(2)
  if (!outfile) {
    throw new Error('usage: build.mjs <outfile> [version]')
  }
  await buildOge(outfile, version)
}
