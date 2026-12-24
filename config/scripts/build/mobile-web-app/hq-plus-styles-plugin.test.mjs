import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { HQ_PLUS_STYLE_FILES, readHqPlusStyles } from './hq-plus-styles-plugin.mjs'

const read = (path) =>
  readFile(fileURLToPath(new URL(`../../../../${path}`, import.meta.url)), 'utf8')
const tight = (css) => css.replace(/\s+/g, '').replace(/\b0\./g, '.')

it('the phone HQ+ background comes from the Mac stylesheet', async () => {
  const [{ css, fontFile }, mac, phone, ...importers] = await Promise.all([
    readHqPlusStyles(),
    read('src/shared/hq-plus-views/hq-plus.css'),
    read('src/shared/hq-plus-views/hq-plus-phone.css'),
    // The screen imports the cards, and so their file, before its own styles.
    read('src/renderer/src/components/orca-plus/hq-plus/HqPlusProjectCard.tsx'),
    read('src/renderer/src/components/orca-plus/hq-plus/HqPlusScreen.tsx')
  ])
  const spots = mac.match(/\n\.hq-plus::before \{[^}]*?background:([^;]+);/)?.[1] ?? ''
  expect(spots.match(/radial-gradient/g)).toHaveLength(4)
  expect(tight(css)).toContain(tight(spots))
  expect(fontFile).toMatch(/Geist-Variable\.woff2$/)

  // The phone's own file says where the ground lies, never how it looks.
  expect(phone.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(
    /#[\da-f]{3,8}\b|rgba?\(|hsla?\(|gradient|color-mix|--hqp-[\w-]+\s*:|font-family/i
  )
  // The cascade is the Mac's: the same files in the same order.
  const imported = [...importers.join('').matchAll(/hq-plus-views\/([\w-]+\.css)'/g)].map(
    ([, file]) => file
  )
  expect(HQ_PLUS_STYLE_FILES).toEqual([...imported, 'hq-plus-phone.css'])
})
