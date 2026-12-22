import { spawnSync } from 'node:child_process'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveOxlintInvocation } from '../../tool-invocation/oxlint-cli-invocation.mjs'

const projectDir = fileURLToPath(new URL('../../../..', import.meta.url))
const CONFIG = join(projectDir, 'config', 'oxlint-mobile-undeclared-names.json')

// esbuild takes a name nobody declares for a global, so it builds fine and throws once the phone reads it.
export function assertNoUndeclaredNames(paths) {
  const { command, prefixArgs } = resolveOxlintInvocation(projectDir)
  const run = spawnSync(
    command,
    [...prefixArgs, '-c', CONFIG, '--disable-nested-config', '-f', 'json', ...paths],
    { cwd: projectDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true }
  )
  let report
  try {
    report = JSON.parse(run.stdout)
  } catch {
    throw new Error(
      `the undeclared-name check did not run: ${run.error?.message ?? (run.stderr || run.stdout)}`
    )
  }
  if (report.diagnostics.length > 0) {
    throw new Error(
      `the phone's code uses ${String(report.diagnostics.length)} undeclared name(s), each a ReferenceError on the phone:\n${report.diagnostics
        .map(({ filename, labels, message }) => {
          const line = labels?.[0]?.span?.line
          return `  ${relative(projectDir, join(projectDir, filename))}${line ? `:${String(line)}` : ''}: ${message}`
        })
        .join('\n')}`
    )
  }
  if (run.status !== 0 || !(report.number_of_files > 0)) {
    throw new Error(
      `the undeclared-name check read ${String(report.number_of_files)} file(s) and exited ${String(run.status)}: ${run.stderr}`
    )
  }
}
