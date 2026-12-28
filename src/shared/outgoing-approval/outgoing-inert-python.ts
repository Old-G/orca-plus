// Custom build (OG1): whether a Python text could reach anything but files and a local database. A list of
// what is known to be harmless: whatever is not on it, or cannot be read for sure, is not inert.

const STRING_START = /([A-Za-z_]\w*)?("""|'''|"|')/y
// A field with a quoted brace, a nested field or a nested quote is not read.
const F_STRING = /^(?:[^{}]|\{\{|\}\}|\{(?!\{)(?:[^{}'"]|'[^{}'"]*'|"[^{}'"]*")*\})*$/
const F_FIELD = /\{\{|\{([^{}]*)\}/g

/** The code with every string emptied, f-string fields kept as code; null when a string is not read for sure. */
function codeOf(text: string): string | null {
  let code = ''
  let i = 0
  while (i < text.length) {
    if (text[i] === '#') {
      const end = text.indexOf('\n', i)
      i = end === -1 ? text.length : end
      continue
    }
    STRING_START.lastIndex = i
    const start = STRING_START.exec(text)
    if (!start) {
      const word = /^(?:\d+|\w+)/.exec(text.slice(i, i + 200))?.[0] ?? text[i]
      code += word
      i += word.length
      continue
    }
    const [all, prefix = '', quote] = start
    const from = i + all.length
    let to = from
    while (to < text.length && !text.startsWith(quote, to)) {
      if (quote.length === 1 && text[to] === '\n') {
        return null
      }
      to += text[to] === '\\' ? 2 : 1
    }
    if (to >= text.length) {
      return null
    }
    const body = text.slice(from, to)
    code += '""'
    if (/[ft]/i.test(prefix)) {
      if (!F_STRING.test(body)) {
        return null
      }
      code += [...body.matchAll(F_FIELD)].map(([, field]) => (field ? `(${field})` : '')).join('')
    }
    i = to + quote.length
  }
  return code
}

const MODULE = String.raw`(?:re|json|sqlite3|collections|time|datetime|pathlib|hashlib)`
const PLAIN_IMPORT = String.raw`(?:os|sys|${MODULE}(?:[ \t]+as[ \t]+\w+)?)`
const NAMES = String.raw`\w+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*\w+(?:[ \t]+as[ \t]+\w+)?)*`
const KNOWN_IMPORT = new RegExp(
  String.raw`(^|[\n;:])[ \t]*(?:import[ \t]+${PLAIN_IMPORT}(?:[ \t]*,[ \t]*${PLAIN_IMPORT})*|from[ \t]+${MODULE}[ \t]+import[ \t]+(${NAMES}))[ \t]*(?=[\n;]|$)`,
  'g'
)

// Why any private or dunder name: it leads from a harmless module to every other one.
const REACHES_FURTHER =
  /\b(?:import|exec|eval|getattr|globals|locals|vars|breakpoint|help|builtins|bltns|operator|attrgetter|methodcaller|urllib|importlib|modules|posix|nt|ctypes|codecs|system|popen|load_extension|enable_load_extension)\b|(?<![\w.])compile\b|\b(?!__(?:name|file)__\b)__\w+|\._\w|\bos\b(?!\.(?:path|environ)\b)|\bsys\b(?!\.(?:argv|exit|stdin|stdout|stderr)\b)/

export function isInertPython(text: string): boolean {
  // Why control characters: a carriage return ends a comment for Python, not for this reader.
  if (
    /[^\P{Cc}\t\n]/u.test(text) ||
    /coding[:=][ \t]*(?!utf-?8)/i.test(text.split('\n', 2).join('\n'))
  ) {
    return false
  }
  const code = codeOf(text)
  // Why ASCII only: Python folds look-alike letters, so another spelling of `exec` is `exec`.
  if (code === null || /[^\t\n\x20-\x7e]/.test(code)) {
    return false
  }
  const rest = code.replace(
    KNOWN_IMPORT,
    (_all, before: string, names = '') => `${before} ${names}`
  )
  return !REACHES_FURTHER.test(rest)
}
