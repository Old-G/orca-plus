import { expect, it } from 'vitest'
import { classifyShellCommandAll } from './outgoing-shell-rules'

// Why: the gate runs in the main process; a scan that restarts at every word froze the app for seconds.
it.each([
  '| cat a',
  'cat a ',
  '< a ',
  '|',
  '\n',
  '"',
  '$(',
  'cat > a.ts <<E\nx\nE\n',
  "python3 - <<'E'\n'''\nE\n"
])('judges 56 KB of %j within a second', (part) => {
  const start = performance.now()
  classifyShellCommandAll(part.repeat(56_000 / part.length))
  expect(performance.now() - start).toBeLessThan(1000)
})

it('judges a long word next to a deleting rsync within a second', () => {
  const start = performance.now()
  classifyShellCommandAll(`rsync --delete a $A ${'a'.repeat(56_000)}`)
  expect(performance.now() - start).toBeLessThan(1000)
})
