// Custom build (approve-short-list, lead 22.12): a python text that can only read and write files here. An
// agent edits its own sources with one, and the commands such an edit quotes run nowhere.

const TOKEN =
  /#[^\n]*|([a-zA-Z]{0,2})("""(?:\\[\s\S]|(?!""")[^\\])*"""|'''(?:\\[\s\S]|(?!''')[^\\])*'''|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')/g
// Why a list of what may be imported: nothing in these starts a process, opens a connection or runs a text.
const SAFE_MODULES = new Set(
  're json sys os pathlib collections itertools functools datetime time math textwrap string difflib hashlib glob csv io typing statistics random copy'.split(
    ' '
  )
)
const IMPORT = /(?<![\w.])(?:from\s+([\w.]+)\s+import\s+([^\n;]*)|import\s+([^\n;]*))/g
const RUNS_CODE =
  /\b(?:exec|eval|(?<!\bre\.)compile|globals|locals|vars|getattr|setattr|modules|builtins|import_module|breakpoint)\b|__(?!name__|file__)\w/
const OS_USE =
  /(?<!\w)os\b(?!\.(?:path|environ|getcwd|listdir|makedirs|mkdir|walk|sep|stat|getenv)\b)/
const QUOTE_LEFT = /'|(?<!")"(?!")|"{3}/

export function onlyEditsFiles(code: string): boolean {
  let known = true
  const bare = code
    .replace(TOKEN, (_all, prefix: string | undefined, text: string | undefined) =>
      text === undefined
        ? ''
        : // An f-string runs what its braces hold.
          /f/i.test(prefix ?? '')
          ? ` ${text.replace(/["']/g, ' ')} `
          : ' "" '
    )
    .replace(IMPORT, (_all, from?: string, _names?: string, modules?: string) => {
      const names = from === undefined ? (modules ?? '').split(',') : [from]
      // Why no `import os as o` and no `from os import …`: the name would hide what is called.
      known &&= names.every((name) => {
        const plain = name.trim()
        return SAFE_MODULES.has(plain.replace(/^os\.path$/, 'os')) && !/^(?:os|sys)$/.test(from ?? '')
      })
      return ' '
    })
  // A quote left over: the text was not split as python splits it.
  return known && !QUOTE_LEFT.test(bare) && !RUNS_CODE.test(bare) && !OS_USE.test(bare)
}
