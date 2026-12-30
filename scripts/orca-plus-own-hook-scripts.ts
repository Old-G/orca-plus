// Prints an approval script exactly as this version of Orca+ writes it into ~/.orca/agent-hooks.
//   bun scripts/orca-plus-own-hook-scripts.ts outgoing-gate.sh|outgoing-sent.sh
import {
  buildOutgoingGateScript,
  OUTGOING_GATE_SCRIPT_FILE
} from '../src/main/orca-plus/outgoing-approval/outgoing-gate-hook-script'
import {
  buildOutgoingSentScript,
  OUTGOING_SENT_SCRIPT_FILE
} from '../src/main/orca-plus/outgoing-approval/outgoing-sent-hook-script'

const scripts: Record<string, () => string> = {
  [OUTGOING_GATE_SCRIPT_FILE]: buildOutgoingGateScript,
  [OUTGOING_SENT_SCRIPT_FILE]: buildOutgoingSentScript
}
const build = scripts[process.argv[2] ?? '']
if (!build) {
  console.error(`not an approval script: ${process.argv[2]}`)
  process.exit(1)
}
process.stdout.write(build())
