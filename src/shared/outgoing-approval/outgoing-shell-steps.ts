// Custom build (approve-short-list, lead 22.12): the steps of a shell text whose heredoc bodies are cut out —
// words, what a pipe or `<` hands them, where they write. Null at anything it does not read for sure.

export type StepWord = {
  /** Quotes dropped; what the shell expands (`$X`, `$(…)`) stays as typed. */
  text: string
  /** Nothing in it is expanded by this shell, globs included. */
  plain: boolean
  at: number
  end: number
}
export type Step = {
  words: StepWord[]
  /** `X=…` in front of the program or alone. */
  sets: StepWord[]
  /** Something may come in by a pipe or a `<`. */
  fed: boolean
  /** Files a `>` writes. */
  writes: StepWord[]
  /** Heredocs opened here, counted from the start of the text. */
  docs: number[]
}

const KEYWORD = /^(?:if|then|elif|else|fi|while|until|do|done|!|\{|\}|time)$/
const MAX_STEPS = 200
const MAX_DEPTH = 20
const SPACE = /[ \t]/
const ENDS_WORD = /[\s;&|()<>]/

class Reader {
  readonly steps: Step[] = []
  private docs = 0
  private i = 0
  private depth = 0
  /** Set by the first `… | (` or `… | while`: what is inside reads that pipe too. */
  private groupFed = false

  constructor(private readonly text: string) {}

  read(): Step[] | null {
    return this.list(false) && this.i === this.text.length ? this.steps : null
  }

  private list(nested: boolean): boolean {
    this.depth++
    const read = this.depth <= MAX_DEPTH && this.listSteps(nested)
    this.depth--
    return read
  }

  private listSteps(nested: boolean): boolean {
    let step = this.open(false)
    for (;;) {
      while (SPACE.test(this.peek()) || this.text.startsWith('\\\n', this.i)) {
        this.i += this.peek() === '\\' ? 2 : 1
      }
      const ch = this.peek()
      if (ch === '' || ch === ')') {
        return (ch === ')') === nested && this.close(step)
      }
      if (ch === '#') {
        while (this.peek() !== '' && this.peek() !== '\n') {
          this.i++
        }
      } else if (/[\n;|]/.test(ch) || (ch === '&' && this.text[this.i + 1] !== '>')) {
        const pipe = ch === '|' && this.text[this.i + 1] !== '|'
        this.i += this.text[this.i + 1] === ch && ch !== '\n' ? 2 : 1
        if (pipe && this.peek() === '&') {
          this.i++
        }
        if (!this.close(step)) {
          return false
        }
        step = this.open(pipe)
      } else if (ch === '(') {
        if (step.words.length > 0 || step.sets.length > 0) {
          return false
        }
        this.groupFed ||= step.fed
        this.i++
        if (!this.list(true)) {
          return false
        }
        this.i++
      } else if (!(this.redirect(step) ?? this.word(step))) {
        return false
      }
    }
  }

  private peek(): string {
    return this.text[this.i] ?? ''
  }

  private open(fed: boolean): Step {
    return { words: [], sets: [], fed: fed || this.groupFed, writes: [], docs: [] }
  }

  private close(step: Step): boolean {
    if (step.words.length + step.sets.length + step.docs.length + step.writes.length > 0) {
      this.steps.push(step)
    }
    return this.steps.length <= MAX_STEPS
  }

  /** Null when no redirect stands here, false when it cannot be read. */
  private redirect(step: Step): boolean | null {
    const op = /^(?:&>>?|\d*(?:<<-?|>>|>&|>\||<&|<|>))/.exec(
      this.text.slice(this.i, this.i + 12)
    )?.[0]
    if (!op) {
      return null
    }
    this.i += op.length
    if (/[<>(]/.test(this.peek())) {
      return false
    }
    const copy = op.endsWith('&') && /^(?:\d+|-)(?=[\s;&|()]|$)/.exec(this.text.slice(this.i))
    if (copy) {
      this.i += copy[0].length
      return true
    }
    while (SPACE.test(this.peek())) {
      this.i++
    }
    const target = this.readWord()
    if (!target || target.end === target.at) {
      return false
    }
    if (op.includes('<<')) {
      step.docs.push(this.docs++)
    } else if (op.includes('<')) {
      step.fed ||= target.text !== '/dev/null'
    } else if (target.text !== '/dev/null') {
      step.writes.push(target)
    }
    return true
  }

  private word(step: Step): boolean {
    const word = this.readWord()
    if (!word || word.end === word.at) {
      return false
    }
    if (step.words.length > 0) {
      step.words.push(word)
    } else if (/^\w+\+?=/.test(word.text)) {
      step.sets.push(word)
    } else if (KEYWORD.test(word.text)) {
      this.groupFed ||= step.fed
    } else if (/^(?:case|select|function|coproc|\[\[)$/.test(word.text)) {
      return false
    } else {
      step.words.push(word)
    }
    return true
  }

  private readWord(): StepWord | null {
    const at = this.i
    let text = ''
    let plain = true
    for (;;) {
      const ch = this.peek()
      if (ch === '' || ENDS_WORD.test(ch)) {
        // Why: `f()` and `a=(…)` are no words.
        return ch === '(' ? null : { text, plain, at, end: this.i }
      }
      if (ch === "'") {
        const close = this.text.indexOf("'", this.i + 1)
        if (close === -1) {
          return null
        }
        text += this.text.slice(this.i + 1, close)
        this.i = close + 1
      } else if (ch === '"') {
        const body = this.quoted()
        if (!body) {
          return null
        }
        text += body.text
        plain &&= body.plain
      } else if (ch === '\\') {
        text += this.text[this.i + 1] ?? ''
        this.i += 2
      } else if (ch === '\x60') {
        return null
      } else if (ch === '$') {
        const from = this.i
        if (!this.expansion()) {
          return null
        }
        text += this.text.slice(from, this.i)
        plain = false
      } else {
        plain &&= !/[*?[~]/.test(ch)
        text += ch
        this.i++
      }
    }
  }

  private quoted(): { text: string; plain: boolean } | null {
    let text = ''
    let plain = true
    this.i++
    for (;;) {
      const ch = this.peek()
      if (ch === '' || ch === '\x60') {
        return null
      }
      if (ch === '"') {
        this.i++
        return { text, plain }
      }
      if (ch === '\\') {
        text += this.text.slice(this.i, this.i + 2)
        this.i += 2
      } else if (ch === '$') {
        const from = this.i
        if (!this.expansion()) {
          return null
        }
        text += this.text.slice(from, this.i)
        plain = false
      } else {
        text += ch
        this.i++
      }
    }
  }

  private expansion(): boolean {
    const rest = this.text.slice(this.i, this.i + 200)
    const simple = /^\$(?:\w+|[@*#?$!-]|\{[^{}$\x60"'\\\n]*\}|(?=["\s\\/.:,;|)]|$))/.exec(rest)
    if (simple) {
      this.i += simple[0].length
      return true
    }
    if (!rest.startsWith('$(') || rest.startsWith('$((')) {
      return false
    }
    this.i += 2
    if (!this.list(true)) {
      return false
    }
    this.i++
    return true
  }
}

export function shellSteps(text: string): Step[] | null {
  return new Reader(text).read()
}
