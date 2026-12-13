// Custom build (prod-write, Codex 13.12): a .env uploaded to a server is a server config write.

export const ENV_FILE = /(?:^|[\s/'"=<>:])\.env(?:\.[\w-]+)?(?=$|[\s'";|&)<>])/

// Why (Codex 13.12): `scp .env host:/opt/app/ && ssh host restart` uploads the server's config before
// the ssh call, so an upload is its own rule, whatever ssh call follows or whether one does.
const TRANSFER_CALL = /^(?:\S*\/)?(?:scp|rsync)$/
const REMOTE_PATH = /^(?:[\w.@-]+:(?!\/\/)|\[[^\]]+\]:|(?:scp|rsync):\/\/)/
const REDIRECT = /^\d*[<>]/
const DRY_RUN = /^(?:--dry-run|-[a-zA-Z]*n[a-zA-Z]*)$/

/** An scp or rsync call whose destination is a server and whose operands name a .env file. */
export function uploadsEnvFile(segment: string): boolean {
  const args = words(segment)
  if (!TRANSFER_CALL.test(args[0] ?? '')) {
    return false
  }
  const operands: string[] = []
  for (let at = 1; at < args.length; at++) {
    const word = args[at]
    if (REDIRECT.test(word)) {
      // Why: `> log` is the shell's target, not the transfer's; a bare `>` takes the next word.
      at += /^\d*[<>]+&?$/.test(word) ? 1 : 0
    } else if (word === '&') {
      break
    } else if (args[0].endsWith('rsync') && DRY_RUN.test(word)) {
      return false
    } else if (!word.startsWith('-')) {
      operands.push(word)
    }
  }
  return REMOTE_PATH.test(operands.at(-1) ?? '') && operands.some((path) => ENV_FILE.test(path))
}

function words(segment: string): string[] {
  return segment
    .split(/\s+/)
    .map((word) => word.replace(/^[("'`]+|[)"'`]+$/g, ''))
    .filter(Boolean)
}
