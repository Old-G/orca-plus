import { expect, it } from 'vitest'
import { hqClosingVerdict, hqKeepsOpen, hqSaysWaiting } from './hq-closing-line'
import { hqReportStatus } from './hq-report-status'

const SIZE = 65_000
const LONG = {
  'blank lines': '\n',
  'heading rules': '#### ----\n',
  'dash lines': '-----\n',
  'one line of dashes': '-',
  'a line of digits': '1234567890',
  'numbers in a row': '12,',
  'an id and spaces': ' '
}

// PR #572: the Board reads this on the renderer's thread, and 32 KB of blank lines took 8.8 s. A cold CI runner needs ~0.5 s.
it.each(Object.entries(LONG))('reads 65 KB of %s at once', (_name, part) => {
  const long = `T1${part.repeat(SIZE / part.length)}`
  const texts = [long, `${long}\nBLOCKED`, `\`\`\`\n${long}\n\`\`\``]
  for (const read of [hqSaysWaiting, hqReportStatus, hqKeepsOpen, hqClosingVerdict]) {
    for (const text of texts) {
      const started = performance.now()
      read(`${text}\nЧат можно закрывать`)
      expect(performance.now() - started, read.name).toBeLessThan(1_500)
    }
  }
})
