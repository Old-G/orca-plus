// Custom build (approve-short-list, review 22.12): whether every variable in a text is set, in the same
// command, to a place on this machine. A host may sit in a variable of its own or in a .env, so what the
// command does not show is no local place.

const SET_BY_SHELL = /^(?:HOME|PWD|TMPDIR)$/
// Why only these, and the whole value (two reviews of #335): each prints a path of this machine whatever it is
// given. `dirname`, `realpath`, `cat` and `echo` hand an address on, so what they answer is no local place.
const LOCAL_ANSWER = String.raw`"?\$\(\s*(?:mktemp(?:\s+[^\n;|&()$:\x60]*)?|(?:cd\s[^\n;|&]*&&\s*)?pwd(?:\s+-[LP])?|git\s+rev-parse\s+--show-toplevel)\s*\)[\w./-]*"?(?=[\s;&|)]|$)`

// Agents keep the folder they work in in /tmp between calls. Why only with no address in sight: the file may
// have been filled from one (`echo "$T" > /tmp/d; D=$(cat /tmp/d)`).
const KEPT_FOLDER = String.raw`"?\$\(\s*cat\s+["']?(?:/private)?/tmp/[\w./-]+["']?\s*\)[\w./-]*"?(?=[\s;&|)]|$)`
const ADDRESS = /=["']?[\w.@-]+:(?!\/\/)|(?<![\w.@-])[\w.@-]+:[~/](?!\/)/

export function namesLocalPlaces(text: string, shell: string): boolean {
  const answers = ADDRESS.test(shell) ? LOCAL_ANSWER : `${LOCAL_ANSWER}|${KEPT_FOLDER}`
  const names = new Set<string>()
  const collect = (part: string): void => {
    for (const [, name] of part.matchAll(/\$\{?(\w+)/g)) {
      names.add(name)
    }
  }
  collect(text)
  // A Set walks what is added on the way: `P=$R/dist` leads to R.
  for (const name of names) {
    if (SET_BY_SHELL.test(name)) {
      continue
    }
    const values = [
      ...shell.matchAll(
        new RegExp(
          String.raw`(?<![\w$./-])(?:${name}=(?:(${answers})|("[^"\n]*"|'[^'\n]*'|\$\([^\n)]*|[^\s;&|]*))|for\s+${name}\s+in\s([^\n;]*))`,
          'g'
        )
      )
    ]
    const plain = values.flatMap(([, local, value, list]) => (local ? [] : [value ?? list]))
    if (values.length === 0 || plain.some((value) => /:|\$\(|\x60/.test(value))) {
      return false
    }
    plain.forEach(collect)
  }
  return true
}
