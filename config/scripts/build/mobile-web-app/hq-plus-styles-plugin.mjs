import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { compile } from 'tailwindcss'
import { readMobileIosMinimum } from './mobile-web-ios-minimum.mjs'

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
  'hq-plus-midnight.css',
  'hq-plus-calm.css',
  'hq-plus-progress.css',
  'hq-plus-phone.css'
]

const HQ_PLUS_STYLES_PLUGIN_NAME = 'orca-hq-plus-styles'
const HQ_PLUS_STYLES_MODULE = /hq-plus[\\/]hq-plus-mac-styles\.ts$/
const { resolve } = createRequire(import.meta.url)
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

/** The shared views written in the Mac's Tailwind classes: Headquarters and the Approve card. */
export async function tailwindViewSources() {
  const files = (await readdir(viewsDir)).filter((file) =>
    /^(Headquarters|HqPlusApprove)\w*\.tsx$/.test(file)
  )
  return Promise.all(files.map((file) => readFile(join(viewsDir, file), 'utf8')))
}

/** The Tailwind the Mac's build makes from those shared views, for those words only. */
export async function headquartersUtilities(mainCss, sources) {
  const themes = mainCss.match(/^@theme(?: inline)? \{[\s\S]*?^\}/gm) ?? []
  if (themes.length < 2) {
    throw new Error(`${HQ_PLUS_STYLES_PLUGIN_NAME}: main.css no longer has its @theme blocks`)
  }
  const [dark] = taken(mainCss, /^@custom-variant dark .*;$/m, 'the dark variant')
  const [radius] = taken(mainCss, /\n {2}--radius:[^;]+;/, '--radius')
  const tailwind = await compile(
    [
      '@layer theme, base, components, utilities;',
      "@import 'tailwindcss/theme.css' layer(theme);",
      "@import 'tailwindcss/utilities.css' layer(utilities);",
      ...themes,
      dark
    ].join('\n'),
    {
      loadStylesheet: async (id, base) => {
        const path = resolve(id)
        return { path, base, content: await readFile(path, 'utf8') }
      }
    }
  )
  // Only by quotes and spaces: a class may hold a comma or an equals sign, as in grid-cols-[auto_minmax(0,1fr)].
  // Also by spaces alone: `[&_svg:not([class*='size-'])]:size-4` holds quotes of its own.
  const words = new Set(
    sources.flatMap((source) => [
      ...source.split(/[\s'"`]+/),
      ...source.split(/\s+/).map((word) => word.replace(/^['"`]+|['"`,]+$/g, ''))
    ])
  )
  // Why a target: Tailwind writes nested rules, which the oldest iOS of the page cannot read.
  const { code } = await esbuild.transform(tailwind.build([...words].filter(Boolean)), {
    loader: 'css',
    target: `ios${readMobileIosMinimum()}`
  })
  return `${code}\n.hqp-phone-hq,\n.hqp-phone-approve {${radius}\n}\n`
}

export async function readHqPlusStyles() {
  const [mainFile, ...views] = await Promise.all(
    [join(assetsDir, 'main.css'), ...HQ_PLUS_STYLE_FILES.map((file) => join(viewsDir, file))].map(
      (file) => readFile(file, 'utf8')
    )
  )
  const mainCss = mainFile.replace(/\r\n/g, '\n')
  const app = hqPlusAppText(mainCss)
  // First: its @layer line sets the order that the phone file's own @layer base falls into.
  const utilities = await headquartersUtilities(mainCss, await tailwindViewSources())
  const { code } = await esbuild.transform([utilities, app.css, ...views].join('\n'), {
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
