// Custom build (approve-short-list, review 22.12): whether every variable in a text is set, in the same
// command, to a place on this machine. A host may sit in a variable of its own or in a .env, so what the
// command does not show is no local place.

const SET_BY_SHELL = /^(?:HOME|PWD|TMPDIR)$/
// Why a file in /tmp: agents keep the folder they work in there between calls, never a deploy address.
const LOCAL_ANSWER =
  /^["']?(?:\$\(|\x60)\s*(?:(?:mktemp|pwd|dirname|realpath|cd|git\s+rev-parse)\b|cat\s+["']?(?:\/private)?\/tmp\/)/

export function namesLocalPlaces(text: string, shell: string): boolean {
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
          String.raw`(?<![\w$./-])(?:${name}=("[^"\n]*"|'[^'\n]*'|\$\([^\n)]*|[^\s;&|]*)|for\s+${name}\s+in\s([^\n;]*))`,
          'g'
        )
      )
    ].map(([, value, list]) => value ?? list)
    const plain = values.filter((value) => !LOCAL_ANSWER.test(value))
    if (values.length === 0 || plain.some((value) => /:|\$\(|\x60/.test(value))) {
      return false
    }
    plain.forEach(collect)
  }
  return true
}
