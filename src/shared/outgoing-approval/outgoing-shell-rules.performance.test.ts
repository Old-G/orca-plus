import { expect, it } from 'vitest'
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

it.each(["python3 <<'E'\nE\n", 'cat a ', '< a ', '|', '\n', '"', '$('])(
  'judges 56 KB of %j within a second',
  (part) => {
    const start = performance.now()
    classifyShellCommandAll(part.repeat(56_000 / part.length))
    expect(performance.now() - start).toBeLessThan(1000)
  }
)
