import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const ROOT = join(__dirname, '../..')
const HQ = ['src/renderer/src/components/orca-plus', 'src/shared/hq*', 'mobile/src/hq-plus']
const FILES = [
  'HqPlusMetro',
  'HqPlusMetroTask',
  'HqPlusRiver',
  'HqPlusGraph',
  'HqPlusSide',
  'HqPlusTicker',
  'HqPlusChatsBy',
  'HqCommandBox',
  'hq-plus-metro',
  'hq-plus-metro-model',
  'hq-plus-river-graph',
  'hq-plus-ticker-mark',
  'MobileHqPlusFeed',
  'MobileHqPlusProjectFeed',
  'MobileWork',
  'MobileWorkRows'
]
const MODES = ["'metro'", "'river'", "'graph'"]

/** `file:line:text` of every hit outside tests; throws when git itself fails, so no answer is never «clean». */
function hits(names: readonly string[], paths: readonly string[], ...flags: string[]): string[] {
  const args = ['grep', '-nI', '--untracked', ...flags, ...names.flatMap((name) => ['-e', name])]
  const ran = spawnSync('git', [...args, '--', ...paths, ':!*.test.ts', ':!*.test.tsx'], {
    cwd: ROOT,
    encoding: 'utf8'
  })
  if (ran.status !== 0 && ran.status !== 1) {
    throw new Error(`git grep: ${ran.error?.message ?? ran.stderr}`)
  }
  return ran.stdout.split('\n').filter(Boolean)
}

it('no code of the removed HQ+ screens is left', () => {
  // The search itself works: Map stays.
  expect(hits(['HqPlusMapLayout'], ['src'], '-w', '-F')).not.toEqual([])
  expect(hits(FILES, ['src', 'mobile/src', 'mobile/app'], '-w', '-F')).toEqual([])
  expect(hits(MODES, HQ, '-F')).toEqual([])
})
