import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import ts from 'typescript-api'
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

/** Every word of a class in one source: what className is given, and strings with a class of their own. */
function classWords(source, known) {
  const words = new Set()
  const split = (text) => text.split(/\s+/).filter(Boolean)
  const ofClass = (parts) => parts.some((part) => part.includes('-') && known(part))
  const add = (node, always) => {
    if (ts.isTemplateExpression(node)) {
      const pieces = [node.head, ...node.templateSpans.map((span) => span.literal)]
      const cut = pieces.some(({ text }) => /\w-$|^-\w/.test(text))
      if (always || cut || ofClass(pieces.flatMap((piece) => split(piece.text)))) {
        throw new Error(`a class is written in pieces: ${node.getText()}`)
      }
    }
    if (ts.isStringLiteralLike(node)) {
      const parts = split(node.text)
      if (always || ofClass(parts)) {
        parts.forEach((part) => words.add(part))
      }
    }
  }
  const visit = (node, inClass) => {
    // What a condition compares with is no class.
    if (ts.isBinaryExpression(node) && /^[!=]==$/.test(node.operatorToken.getText())) {
      return
    }
    const here = inClass || (ts.isJsxAttribute(node) && node.name.getText() === 'className')
    add(node, here)
    ts.forEachChild(node, (child) => visit(child, here))
  }
  visit(ts.createSourceFile('view.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX))
  return words
}

/** Read here, not asked of the build: a view its list forgets is what these tests look for. */
async function viewsNamed(pattern) {
  const files = (await readdir(new URL('../../../../src/shared/hq-plus-views/', import.meta.url)))
    .filter((file) => pattern.test(file))
    .sort()
  return Promise.all(files.map((file) => read(`src/shared/hq-plus-views/${file}`)))
}

/** The page's own styles carry this one for every screen. */
const pageScrollbars = () => read('src/shared/styles/scrollbar-sleek.css')

function knownIn(styles) {
  const sheet = styles.replace(/\\(.)/g, '$1')
  return (word) => {
    for (let at = sheet.indexOf(`.${word}`); at !== -1; at = sheet.indexOf(`.${word}`, at + 1)) {
      if (!/[\w-]/.test(sheet[at + word.length + 1] ?? '')) {
        return true
      }
    }
    return false
  }
}

it("every class of the shared Headquarters views is in the phone's stylesheet", async () => {
  const [{ css }, sources, scrollbars] = await Promise.all([
    readHqPlusStyles(),
    viewsNamed(/^Headquarters\w*\.tsx$/),
    pageScrollbars()
  ])
  const known = knownIn(`${css}\n${scrollbars}`)
  expect(() => classWords('<i className={`gap-${n}`} />', known)).toThrow('in pieces')
  expect(() => classWords('const tone = `rounded-full bg-${hue}-800`', known)).toThrow('in pieces')
  expect(() => classWords('const tone = `bg-${hue}-800`', known)).toThrow('in pieces')
  const words = new Set(sources.flatMap((source) => [...classWords(source, known)]))
  for (const word of ['rounded-full', 'gap-1.5', 'dark:text-amber-300', 'focus-visible:ring-2']) {
    expect(words).toContain(word)
  }
  expect([...words].filter((word) => !known(word))).toEqual([])

  // The Mac's own build sees them too: Tailwind reads src/renderer alone unless main.css names the folder.
  expect(await read('src/renderer/src/assets/main.css')).toMatch(
    /^@source '\.\.\/\.\.\/\.\.\/shared\/hq-plus-views\/\*\*\/\*\.tsx';$/m
  )

  // The reset is in Tailwind's own layer: outside of it, it would beat every one of these classes.
  expect(css).toMatch(/@layer theme,\s*base,\s*components,\s*utilities/)
  expect(css.split(':where(.hqp-phone-rows),')).toHaveLength(2)
  expect(css).toContain('@layer base{:where(.hqp-phone-rows),')
})

it("every class of the shared approve card is in the phone's stylesheet", async () => {
  const [{ css }, sources, scrollbars] = await Promise.all([
    readHqPlusStyles(),
    viewsNamed(/^HqPlusApprove\w*\.tsx$/),
    pageScrollbars()
  ])
  const known = knownIn(`${css}\n${scrollbars}`)
  const words = new Set(sources.flatMap((source) => [...classWords(source, known)]))
  // One from each part, so a part that is moved or renamed is not skipped in silence.
  for (const word of ['max-h-[40vh]', 'mt-px', 'opacity-70', 'max-w-48', 'max-h-[70vh]']) {
    expect(words).toContain(word)
  }
  expect([...words].filter((word) => !known(word))).toEqual([])
})
