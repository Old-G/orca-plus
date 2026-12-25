// Prints one shard of a project's native compiler diagnostics in `tsc --pretty false` form.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { API, DiagnosticCategory } from 'typescript/unstable/sync'

const [config, shardText, shardCountText] = process.argv.slice(2)
const shard = Number(shardText)
const shardCount = Number(shardCountText)
if (!config || !(Number.isInteger(shard) && shard >= 0 && shard < shardCount)) {
  throw new Error('Use <config> <shard> <shard count>')
}

function location({ fileName, pos }) {
  const before = readFileSync(fileName, 'utf8').slice(0, pos)
  const lineStart = before.lastIndexOf('\n') + 1
  const line = before.split('\n').length
  const name = path.relative(process.cwd(), fileName).replaceAll('\\', '/')
  return `${name}(${line},${pos - lineStart + 1}): `
}

const api = new API({ cwd: process.cwd() })
try {
  const configFile = path.resolve(config)
  const project = api.updateSnapshot({ openProjects: [configFile] }).getProject(configFile)
  if (!project) {
    throw new Error(`Compiler did not open ${config}`)
  }
  const { program } = project
  const files = [...program.getSourceFileNames()].sort()
  const start = Math.floor((files.length * shard) / shardCount)
  const end = Math.floor((files.length * (shard + 1)) / shardCount)
  const diagnostics = [
    ...program.getConfigFileParsingDiagnostics(),
    ...program.getProgramDiagnostics()
  ]
  const { composite, declaration } = program.getCompilerOptions()
  for (const file of files.slice(start, end)) {
    diagnostics.push(
      ...program.getSyntacticDiagnostics(file),
      ...program.getBindDiagnostics(file),
      ...program.getSemanticDiagnostics(file)
    )
    if (composite || declaration) {
      diagnostics.push(...program.getDeclarationDiagnostics(file))
    }
  }
  // getGlobalDiagnostics would check the whole project here; the comparison only reads per-file errors.
  const errors = new Set(
    diagnostics
      .filter(({ category }) => category === DiagnosticCategory.Error)
      .map(
        (entry) => `${entry.fileName ? location(entry) : ''}error TS${entry.code}: ${entry.text}`
      )
  )
  console.log(JSON.stringify({ start, end, total: files.length, errors: [...errors] }))
} finally {
  api.close()
}
