// Exit 0 when two copies of a hook config differ only in the hooks Orca+ itself manages.
//   bun scripts/orca-plus-shared-hooks-compare.ts <before.json> <after.json>
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import {
  createManagedCommandMatcher,
  stripManagedHookEntries
} from '../src/main/agent-hooks/installation/commands/managed-hook-command-matching'
import { isPlainRecord } from '../src/shared/validation/plain-record'

const OWN_SCRIPTS = ['claude-hook.sh', 'codex-hook.sh', 'outgoing-gate.sh', 'outgoing-sent.sh']

function withoutOwnHooks(path: string): { rest: unknown; own: string[] } {
  const config: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (!isPlainRecord(config)) {
    throw new Error('not a JSON object')
  }
  const hooks = config.hooks
  if (!isPlainRecord(hooks)) {
    return { rest: config, own: [] }
  }
  const own = OWN_SCRIPTS.filter((script) =>
    stripManagedHookEntries(
      hooks as Parameters<typeof stripManagedHookEntries>[0],
      createManagedCommandMatcher(script)
    )
  )
  if (Object.keys(hooks).length === 0) {
    delete config.hooks
  }
  return { rest: config, own }
}

const [before, after] = process.argv.slice(2).map(withoutOwnHooks)
// Why: a gate or status hook that did not come back is a loss, not a rewrite.
const lost = before.own.filter((script) => !after.own.includes(script))
if (lost.length > 0 || after.own.length === 0) {
  console.error(`Orca+ hooks gone: ${lost.join(', ') || 'none left'}`)
  process.exit(1)
}
process.exit(isDeepStrictEqual(before.rest, after.rest) ? 0 : 1)
