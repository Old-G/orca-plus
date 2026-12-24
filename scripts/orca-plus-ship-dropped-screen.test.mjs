import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const script = readFileSync(join(import.meta.dirname, 'orca-plus-ship.sh'), 'utf8')
const cut = (name) => script.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}$`, 'm'))[0]
const INSTALLED = 'a'.repeat(40)
let dir

const git = (...args) =>
  execFileSync(
    'git',
    ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
    {
      encoding: 'utf8'
    }
  ).trim()

function commit() {
  git('commit', '-q', '--allow-empty', '-m', 'change')
  return git('rev-parse', 'HEAD')
}

function point(pointer, commitKey, shown, mainCommit = INSTALLED) {
  writeFileSync(
    join(dir, 'renderer-overlay', pointer),
    JSON.stringify({ dir: 'x', [commitKey]: shown, mainCommit })
  )
}

function check(dropShipped = 0) {
  const { status, stdout } = spawnSync(
    'bash',
    [
      '-c',
      `set -euo pipefail
      repo=$1 profile=$1 ship_head=$(git -C "$1" rev-parse HEAD) drop_shipped=$2 dry=0
      step() { echo "$1"; }
      installed_bundle_commit() { echo ${INSTALLED}; }
      ${cut('refuse_dropped_screen')}
      ${cut('refuse_dropped_overlay')}
      if ! refuse_dropped_screen; then exit 4; fi`,
      'bash',
      dir,
      String(dropShipped)
    ],
    { encoding: 'utf8' }
  )
  return { status, stdout }
}

describe('a full ship over a change shipped without a restart', () => {
  let shipped
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-ship-'))
    mkdirSync(join(dir, 'renderer-overlay'))
    execFileSync('git', ['init', '-q', dir])
    const start = commit()
    shipped = commit()
    git('reset', '-q', '--hard', start)
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('stops when the shipped phone page is missing from HEAD', () => {
    point('phone.json', 'pageCommit', shipped)
    const stopped = check()
    expect(stopped.stdout).toContain(`STOPPED — Orca+ shows the phone page ${shipped}`)
    expect(stopped.status).toBe(4)
    expect(check(1).status).toBe(0)
    git('merge', '-q', shipped)
    expect(check()).toEqual({ status: 0, stdout: '' })
  })

  it('still stops when the shipped screen is missing from HEAD', () => {
    point('current.json', 'rendererCommit', shipped)
    point('phone.json', 'pageCommit', git('rev-parse', 'HEAD'))
    expect(check().stdout).toContain(`STOPPED — Orca+ shows the screen change ${shipped}`)
  })

  it('goes on without pointers, and past one made for another main', () => {
    expect(check()).toEqual({ status: 0, stdout: '' })
    point('phone.json', 'pageCommit', shipped, 'c'.repeat(40))
    expect(check()).toEqual({ status: 0, stdout: '' })
  })

  it('stops on a pointer it cannot read', () => {
    writeFileSync(join(dir, 'renderer-overlay/phone.json'), '{')
    expect(check().status).toBe(4)
  })
})
