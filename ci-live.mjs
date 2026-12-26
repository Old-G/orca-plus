import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { hashFiles } from './scripts/orca-plus-reuse-output.mjs'
const stamp = JSON.parse(readFileSync('node_modules/.cache/orca-plus-reuse-output/mobile-web.json', 'utf8'))
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 2 ** 28 })
const tracked = new Set(git('ls-files').split('\n'))
const opened = new Set()
for (const [, raw] of readFileSync('/tmp/trace', 'utf8').matchAll(/open(?:at)?\((?:[^",]*, )?"([^"]+)"[^\n]*= \d+/g)) {
  let p = raw.startsWith(process.cwd() + '/') ? raw.slice(process.cwd().length + 1) : raw
  if (tracked.has(p)) opened.add(p)
}
const inputs = new Set(stamp.inputs)
const keyed = (p) => inputs.has(p) || /^(mobile|config)\//.test(p) || ['package.json', 'pnpm-lock.yaml', 'tsconfig.json', 'scripts/orca-plus-reuse-output.mjs'].includes(p)
const missed = [...opened].filter((p) => !keyed(p))
console.log(`tracked files opened by the build: ${opened.size}; outside mobile/ and config/: ${[...opened].filter((p) => !/^(mobile|config)\//.test(p)).length}; inputs in the record: ${inputs.size}`)
console.log('OPENED BUT NOT IN THE KEY:', JSON.stringify(missed, null, 1))
const now = () => hashFiles('.', stamp.inputs)
console.log('unchanged:', now() === stamp.inputsHash)
for (const f of ['src/shared/hq-plus-views/hq-plus-progress.css', 'src/renderer/src/assets/main.css', 'src/shared/styles/scrollbar-sleek.css', 'src/main/index.ts', 'src/shared/hq-plus-views/hq-plus-new.css']) {
  const old = tracked.has(f) ? readFileSync(f) : null
  appendFileSync(f, '\n')
  console.log(f, now() === stamp.inputsHash ? 'reused' : 'rebuilds')
  old ? writeFileSync(f, old) : execFileSync('rm', [f])
}
if (opened.size < 1000) throw new Error('the trace saw too little')
if (missed.length) process.exit(1)
