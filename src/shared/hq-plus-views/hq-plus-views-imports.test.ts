import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

// The Mac and the phone page both draw these files, and a phone has neither the Mac's store nor its preload.
it('the shared HQ+ views import no store, preload or RPC', () => {
  const files = readdirSync(__dirname).filter(
    (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file)
  )
  expect(files).toEqual(expect.arrayContaining(['HqPlusBoardRow.tsx', 'hq-plus-look.ts']))
  for (const file of files) {
    const code = readFileSync(join(__dirname, file), 'utf8')
    const from = [
      ...code.matchAll(/(?:\bfrom|\bimport|\bimport\(|\brequire\()\s*['"]([^'"]+)['"]/g)
    ].map(([, path = '']) => path)
    // Itself, plain HQ facts beside it, and React.
    expect(
      from.filter(
        (path) =>
          !/^(react|\.\/[\w-]+|\.\.\/hq-(progress|plus-palette|plus-decor|plus-kinds|plus-text|plus-card-words|overview|headquarters|work-topic)|\.\.\/outgoing-approval\/[\w-]+|\.\.\/agent-session\/requests\/lead-summary-pin)$/.test(
            path
          )
      ),
      file
    ).toEqual([])
    expect(code, file).not.toMatch(/window\.api|useAppStore|appStoreActions/)
  }
})
