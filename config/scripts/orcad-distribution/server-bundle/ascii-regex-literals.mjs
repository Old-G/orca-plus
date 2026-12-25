import { readFile } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import ts from 'typescript-api'

const NON_ASCII = /[^\0-\x7f]/

/** Escapes one regex literal per UTF-16 unit; an identity escape (`\？`) reuses its own backslash. */
function asciiRegexLiteral(literal) {
  return literal.replace(/\\?[^\0-\x7f]|\\[\0-\x7f]/g, (match) => {
    const unit = match.at(-1)
    return NON_ASCII.test(unit) ? `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}` : match
  })
}

/** Rewrites only regex literals: esbuild already escapes strings, and String.raw would change value. */
export function escapeRegexLiterals(source, fileName) {
  if (!NON_ASCII.test(source)) {
    return source
  }
  const kind = extname(fileName) === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, false, kind)
  let output = ''
  let copied = 0
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      const start = node.getStart(file)
      output += source.slice(copied, start) + asciiRegexLiteral(source.slice(start, node.end))
      copied = node.end
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return output + source.slice(copied)
}

export const asciiRegexLiterals = {
  name: 'ascii-regex-literals',
  setup(pluginBuild) {
    pluginBuild.onLoad({ filter: /[\\/]src[\\/].*\.tsx?$/ }, async ({ path }) => {
      if (/[\\/]node_modules[\\/]/.test(path)) {
        return undefined
      }
      const source = await readFile(path, 'utf8')
      const contents = escapeRegexLiterals(source, path)
      return contents === source
        ? undefined
        : { contents, loader: extname(path).slice(1), resolveDir: dirname(path) }
    })
  }
}
