// Exit 0 when two copies of a hook config differ only in the hooks Orca+ itself manages.
//   bun scripts/orca-plus-shared-hooks-compare.ts <before.json> <after.json>
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { plugin } from 'bun'

// Why: the app's matcher imports two workspace modules; serving their sources needs no node_modules.
plugin({
  name: 'process-host-sources',
  setup(build) {
    for (const name of ['windows-path-executable', 'windows-system-binary']) {
      build.module(`@orca/process-host/${name}`, async () => ({
        exports: await import(`../src/packages/process-host/src/${name}.ts`),
        loader: 'object'
      }))
    }
  }
})
const { createManagedCommandMatcher, stripManagedHookEntries } =
  await import('../src/main/agent-hooks/installation/commands/managed-hook-command-matching')
const { outgoingGateCovers, outgoingGateEntries } =
  await import('../src/main/orca-plus/outgoing-approval/outgoing-gate-coverage')
const { isPlainRecord } = await import('../src/shared/validation/plain-record')

const OWN_SCRIPTS = ['claude-hook.sh', 'codex-hook.sh', 'outgoing-gate.sh', 'outgoing-sent.sh']

type Gates = ReturnType<typeof outgoingGateEntries>

function withoutOwnHooks(path: string): {
  rest: unknown
  own: string[]
  blocking: number
  gates: Gates
} {
  const config: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (!isPlainRecord(config)) {
    throw new Error('not a JSON object')
  }
  // Why counted before stripping: a launch rewrites the gate without a fail-closed setting added to it.
  const blocking = JSON.stringify(config).split('"onFailure":"block"').length - 1
  const hooks = config.hooks
  if (!isPlainRecord(hooks)) {
    return { rest: config, own: [], blocking, gates: [] }
  }
  const gates = outgoingGateEntries(hooks.PreToolUse)
  const own = OWN_SCRIPTS.filter((script) =>
    stripManagedHookEntries(
      hooks as Parameters<typeof stripManagedHookEntries>[0],
      createManagedCommandMatcher(script)
    )
  )
  if (Object.keys(hooks).length === 0) {
    delete config.hooks
  }
  return { rest: config, own, blocking, gates }
}

const [before, after] = process.argv.slice(2).map(withoutOwnHooks)
// Why: a gate or status hook that did not come back is a loss, not a rewrite.
const lost = before.own.filter((script) => !after.own.includes(script))
if (lost.length > 0 || after.own.length === 0) {
  console.error(`Orca+ hooks gone: ${lost.join(', ') || 'none left'}`)
  process.exit(1)
}
if (after.blocking < before.blocking) {
  console.error('a hook no longer fails closed (onFailure: block is gone)')
  process.exit(1)
}
// Why: a gate entry still there may no longer be asked about commands or connectors, or no longer hold them.
// Why the installed script and not the one from before: settings restored from another home ran a gate that
// was not there, and a launch repairs the path.
const installedGate = join(homedir(), '.orca', 'agent-hooks', 'outgoing-gate.sh')
const gates = existsSync(installedGate)
  ? after.gates.filter(({ script }) => script === installedGate)
  : []
if (after.own.includes('outgoing-gate.sh') && !outgoingGateCovers(gates)) {
  console.error('the outgoing gate no longer holds every command and connector call')
  process.exit(1)
}
const closed = (list: Gates): Gates => list.filter((gate) => gate.failsClosed)
if (outgoingGateCovers(closed(before.gates)) && !outgoingGateCovers(closed(gates))) {
  console.error('the outgoing gate no longer fails closed (onFailure: block is gone)')
  process.exit(1)
}
process.exit(isDeepStrictEqual(before.rest, after.rest) ? 0 : 1)
