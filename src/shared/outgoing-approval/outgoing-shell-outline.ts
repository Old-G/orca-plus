// Custom build (GC1): the steps of a command and the heredocs they open, read as bash reads them. Whatever is
// not read for sure gives no outline at all, and then nothing written by the command is left out of a rule.

/** `at` is the `<<`; the body stands in `from`..`to`, its closing word ends at `end`. */
export type Heredoc = {
  at: number
  from: number
  to: number
  end: number
  /** Nothing in the body is expanded by this shell. */
  quoted: boolean
  /** Opened in a `$(…)` that starts here; null when a step of this shell itself opens it. */
  inside: number | null
  /** Where that `$(…)` closes. */
  closes: number
}

/** One step, a pipe's parts apart. `after` is the separator that ends it. */
export type ShellStep = { from: number; to: number; after: string }
export type ShellOutline = { steps: ShellStep[]; docs: Heredoc[] }

// `arithmetic`: a `<<` in it shifts. `group`: a `( … )` whose steps are this shell's own.
type Frame = { kind: '"' | '`' | 'substitution' | 'group' | 'arithmetic' | '${'; at: number }
type Waiting = { doc: Heredoc; word: string; tabs: boolean; depth: number }

const OPENER = /<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n$\x60\\]+)"|(\\?)([\w.-]+))(?=[\s;&|)<>]|$)/y
const ANSI = /'(?:[^'\\]|\\[\s\S])*'/y
const CASE = /(?<![\w-])case\s[^\n;]*\sin(?=\s|$)/
const MAX_DOCS = 60

export function shellOutline(text: string): ShellOutline | null {
  const frames: Frame[] = []
  const steps: ShellStep[] = []
  const docs: Heredoc[] = []
  let waiting: Waiting[] = []
  let from = 0
  const top = (): Frame | undefined => frames.at(-1)
  const ownStep = (): boolean => frames.every(({ kind }) => kind === 'group')
  const endStep = (at: number, after: string): void => {
    steps.push({ from, to: at, after })
    from = at + after.length
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    const kind = top()?.kind
    if (ch === '\\') {
      i++
      continue
    }
    if (kind === '"' || kind === '${') {
      if (ch === (kind === '"' ? '"' : '}')) {
        frames.pop()
      } else if (ch === '$' && text[i + 1] === '(') {
        frames.push({ kind: text[i + 2] === '(' ? 'arithmetic' : 'substitution', at: ++i })
      } else if (ch === '$' && text[i + 1] === '{') {
        frames.push({ kind: '${', at: ++i })
      } else if (ch === '`') {
        frames.push({ kind: '`', at: i })
      } else if (kind === '${' && /["']/.test(ch)) {
        return null
      }
      continue
    }
    if (ch === "'") {
      ANSI.lastIndex = i
      const close =
        text[i - 1] === '$' ? i + (ANSI.exec(text)?.[0].length ?? 0) - 1 : text.indexOf("'", i + 1)
      if (close < i) {
        return null
      }
      i = close
    } else if (ch === '"') {
      frames.push({ kind: '"', at: i })
    } else if (ch === '`') {
      if (kind === '`') {
        frames.pop()
      } else {
        frames.push({ kind: '`', at: i })
      }
    } else if (ch === '$' && text[i + 1] === '{') {
      frames.push({ kind: '${', at: ++i })
    } else if (ch === '(') {
      const isArithmetic = text[i + 1] === '(' || kind === 'arithmetic'
      const isOwn = ownStep() && !/[$<>=\w]/.test(text[i - 1] ?? '')
      frames.push({
        kind: isArithmetic ? 'arithmetic' : isOwn ? 'group' : 'substitution',
        at: i
      })
      if (isOwn && !isArithmetic) {
        endStep(i, '(')
      }
    } else if (ch === ')') {
      const closed = frames.pop()
      if (!closed || closed.kind === '`') {
        return null
      }
      if (closed.kind === 'group') {
        endStep(i, ')')
      }
      for (const { doc } of waiting) {
        if (doc.inside === closed.at) {
          return null
        }
      }
      for (const doc of docs) {
        if (doc.inside === closed.at) {
          doc.closes = i
        }
      }
    } else if (kind === 'arithmetic') {
      continue
    } else if (ch === '#' && /[\s;&|(]/.test(text[i - 1] ?? '\n')) {
      const end = text.indexOf('\n', i)
      i = (end === -1 ? text.length : end) - 1
    } else if (ch === '<' && text.startsWith('<<<', i)) {
      i += 2
    } else if (ch === '<' && text[i + 1] === '<') {
      OPENER.lastIndex = i
      const opener = OPENER.exec(text)
      if (!opener || docs.length + waiting.length >= MAX_DOCS) {
        return null
      }
      const own = ownStep()
      waiting.push({
        doc: {
          at: i,
          from: 0,
          to: 0,
          end: 0,
          quoted: opener[5] === undefined || opener[4] !== '',
          inside: own ? null : (top()?.at ?? 0),
          closes: 0
        },
        word: opener[2] ?? opener[3] ?? opener[5],
        tabs: opener[1] === '-',
        depth: frames.length
      })
      i += opener[0].length - 1
    } else if (ch === '\n') {
      const line = i
      for (const { doc, word, tabs, depth } of waiting) {
        // A line break in a quote or a deeper `$(…)`: whose text comes next is not sure.
        if (depth !== frames.length) {
          return null
        }
        const close = closingLine(text, i + 1, word, tabs)
        if (close === -1) {
          return null
        }
        const end = text.indexOf('\n', close)
        docs.push(
          Object.assign(doc, { from: i + 1, to: close, end: end === -1 ? text.length : end })
        )
        i = doc.end
      }
      if (ownStep()) {
        endStep(line, '\n')
        from = i + 1
      }
      // The closing word's own line break is a separator already passed.
      waiting = []
    } else if (ownStep() && /[;&|]/.test(ch)) {
      const isRedirect = ch === '&' && (/[<>]/.test(text[i - 1] ?? '') || text[i + 1] === '>')
      const isClobber = ch === '|' && text[i - 1] === '>'
      if (!isRedirect && !isClobber) {
        const after = /^(?:&&|\|\||\|&|;;|[;&|])/.exec(text.slice(i, i + 2))?.[0] ?? ch
        endStep(i, after)
        i += after.length - 1
      }
    }
  }
  if (frames.length > 0 || waiting.length > 0) {
    return null
  }
  endStep(text.length, '')
  // Why: the `)` of a pattern closes nothing, so past one no quote is where it seems.
  return CASE.test(withoutBodies(text, docs)) ? null : { steps, docs }
}

/** The text with these heredocs' bodies cut out, their closing words too. */
export function withoutBodies(text: string, docs: Heredoc[]): string {
  let out = ''
  let from = 0
  for (const doc of docs) {
    out += text.slice(from, doc.from)
    from = Math.min(doc.end + 1, text.length)
  }
  return out + text.slice(from)
}

function closingLine(text: string, from: number, word: string, tabs: boolean): number {
  for (let at = from; at <= text.length;) {
    const next = text.indexOf('\n', at)
    const line = text.slice(at, next === -1 ? text.length : next)
    if ((tabs ? line.replace(/^\t+/, '') : line) === word) {
      return at
    }
    if (next === -1) {
      return -1
    }
    at = next + 1
  }
  return -1
}
