import { expect, it } from 'vitest'
import { runsWritingScript } from './outgoing-server-script'
import { classifyShellCommandAll } from './outgoing-shell-rules'

// Why: the gate runs in the main process; a scan that restarts at every word froze the app for seconds.
it('a long pipe or a long rsync word is judged in linear time', () => {
  const long = ['| cat a'.repeat(8000), `rsync --delete a $A ${'a'.repeat(56_000)}`]
  for (const command of long) {
    const start = performance.now()
    classifyShellCommandAll(command)
    expect(performance.now() - start).toBeLessThan(1000)
  }
})

it.each([
  'cat a ',
  '< a ',
  '|',
  '\n',
  '"',
  '$(',
  'sqlite3 "$A" ',
  'A="file:x?mode=ro"; sqlite3 "$A" "source"; orca-plus-pulse.db;',
  '\ntimeout -k 5 docker exec a python x',
  'docker a '
])('judges 56 KB of %j within a second', (part) => {
  const start = performance.now()
  classifyShellCommandAll(part.repeat(56_000 / part.length))
  expect(performance.now() - start).toBeLessThan(1000)
})

// Why alone: the older rules take most of a second on this line, and a busy machine tips it over.
it('looks for a writing script in 56 KB of calls in linear time', () => {
  const command = `ssh h docker exec -e DRY=1 a python ${'x '.repeat(280)}; `.repeat(95)
  const start = performance.now()
  expect(runsWritingScript(command)).toBe(false)
  expect(performance.now() - start).toBeLessThan(500)
})

it('looks for the verb behind 56 KB of options in linear time', () => {
  const calls = `ssh h docker ${'a '.repeat(280)}python; `.repeat(95)
  const unsure = `ssh h "docker \\"a; python b" 'c'"$D"; `.repeat(95)
  const joined = `ssh h 'docker a'${"\\''b'".repeat(9000)} python`
  for (const command of [
    calls,
    `ssh h docker ${'python a '.repeat(6200)}`,
    `${unsure}${' python a'.repeat(5800)}`,
    joined
  ]) {
    const start = performance.now()
    expect(runsWritingScript(command)).toBe(false)
    expect(performance.now() - start).toBeLessThan(500)
  }
})
