import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'

const scripts = resolve(import.meta.dirname, '../../scripts')
const installers = readdirSync(scripts).filter((name) => name.endsWith('-launchd.sh'))

// Why: on a loaded Mac the Background class gets almost no CPU, so the `orca` command hangs until its timeout.
it.skipIf(process.platform === 'win32')('scheduled jobs never run in the Background class', () => {
  expect(installers).toEqual(
    expect.arrayContaining(['orca-plus-worktree-sweep-launchd.sh', 'sync-upstream-launchd.sh'])
  )
  for (const name of installers) {
    const plist = execFileSync('bash', [join(scripts, name), 'print'], { encoding: 'utf8' })
    expect(plist, name).not.toMatch(/<key>ProcessType<\/key>\s*<string>Background<\/string>/)
    expect(plist, name).toMatch(/<key>Nice<\/key>\s*<integer>10<\/integer>/)
    expect(plist, name).toMatch(/<key>LowPriorityIO<\/key>\s*<true\/>/)
    if (process.platform === 'darwin') {
      execFileSync('plutil', ['-lint', '-s', '-'], { input: plist })
    }
  }
})
