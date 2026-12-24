import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const projectDir = fileURLToPath(new URL('../../../..', import.meta.url))
const viewsDir = join(projectDir, 'src/shared/hq-plus-views')
const assetsDir = join(projectDir, 'src/renderer/src/assets')

/** The Mac's files in the Mac's order (HqPlusProjectCard.tsx, HqPlusScreen.tsx), then what only a phone needs. */
export const HQ_PLUS_STYLE_FILES = [
  'hq-plus-feed.css',
  'hq-plus.css',
  'hq-plus-work.css',
  'hq-plus-board.css',
  'hq-plus-paper.css',
  'hq-plus-palette.css',
  'hq-plus-calm.css',
  'hq-plus-phone.css'
]

const HQ_PLUS_STYLES_PLUGIN_NAME = 'orca-hq-plus-styles'
const HQ_PLUS_STYLES_MODULE = /hq-plus[\\/]hq-plus-mac-styles\.ts$/
const FONT_PLACEHOLDER = 'hq-plus-geist.woff2'

function taken(css, pattern, what) {
  const found = css.match(pattern)
  if (!found) {
    throw new Error(`${HQ_PLUS_STYLES_PLUGIN_NAME}: main.css no longer has ${what}`)
  }
  return found
}

/** What HQ+ inherits on the Mac from the app's own stylesheet: the font, its stacks and the body's text. */
export function hqPlusAppText(mainCss) {
  const [face, file] = taken(
    mainCss,
    /@font-face\s*\{[^}]*font-family:\s*'Geist';[^}]*url\('\.\/([^']+)'\)[^}]*\}/,
    "Geist's @font-face"
  )
  const [body] = taken(mainCss, /\n {2}body \{[^}]*\}/, "the body's rule")
  const text = [
    ...['--app-font-family', '--font-sans', '--font-mono'].map(
      (name) => taken(mainCss, new RegExp(`\\n  ${name}:[^;]+;`), name)[0]
    ),
    ...['letter-spacing', '-webkit-font-smoothing'].map(
      // Why rem: the body's em is of its own 16px, not of .hq-plus's smaller text.
      (name) =>
        taken(body, new RegExp(`\\s${name}:[^;]+;`), `the body's ${name}`)[0].replace(
          /(\d)em;/,
          '$1rem;'
        )
    )
  ]
  return {
    fontFile: join(assetsDir, file),
    css: `${face.replace(`./${file}`, FONT_PLACEHOLDER)}\n.hq-plus {${text.join('')}\n}\n`
  }
}

export async function readHqPlusStyles() {
  const [mainCss, ...views] = await Promise.all(
    [join(assetsDir, 'main.css'), ...HQ_PLUS_STYLE_FILES.map((file) => join(viewsDir, file))].map(
      (file) => readFile(file, 'utf8')
    )
  )
  const app = hqPlusAppText(mainCss.replace(/\r\n/g, '\n'))
  const { code } = await esbuild.transform([app.css, ...views].join('\n'), {
    loader: 'css',
    minify: true,
    legalComments: 'none'
  })
  return { fontFile: app.fontFile, css: code.trim() }
}

export const hqPlusStylesPlugin = {
  name: HQ_PLUS_STYLES_PLUGIN_NAME,
  setup(build) {
    build.onLoad({ filter: HQ_PLUS_STYLES_MODULE }, async () => {
      const { fontFile, css } = await readHqPlusStyles()
      const parts = css.split(FONT_PLACEHOLDER).map((part) => JSON.stringify(part))
      return {
        contents: `import font from ${JSON.stringify(fontFile)}\nexport const hqPlusMacStyles = ${parts.join(' + font + ')}\n`,
        loader: 'js',
        resolveDir: assetsDir
      }
    })
  }
}

export const hqPlusStylesShim = {
  // Without it the phone's HQ+ would draw the Mac's markup unstyled, with no error.
  name: 'hq-plus-styles',
  appliesTo: (options) => options.plugins?.includes(hqPlusStylesPlugin) === true
}
