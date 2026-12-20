import type { Rollup } from 'vite'
import { PACKED_BACKEND_AGENT_SESSION_CHUNK } from './main-chunk-classification-rules'
import {
  PACKED_BACKEND_LAZY_CHUNK_PREFIX,
  PACKED_LAZY_CHUNK_PREFIX,
  UNPACKED_CHUNK_PREFIX
} from './main-chunk-entry-groups'
import { collectChunkClosure } from './main-chunk-isolation-guard'

type OutputChunk = Rollup.OutputChunk
type GetModuleInfo = (id: string) => Rollup.ModuleInfo | null

const MAX_EDGES_PER_HOP = 12
const MAX_MODULES_PER_CHUNK = 15

const INTEGRATIONS_CHUNK = `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}integrations`
const FORBIDDEN_UNPACKED_CHUNKS = new Set([
  `${UNPACKED_CHUNK_PREFIX}cli`,
  `${UNPACKED_CHUNK_PREFIX}workers-zod-lazy`
])

// GitHub/GitLab PR refresh loads this chunk at boot on any repo with a forge remote.
export function assertIntegrationsChunkIsolated(
  allMainChunks: readonly OutputChunk[],
  byFileName: Map<string, OutputChunk>,
  getModuleInfo?: GetModuleInfo
): void {
  const chunk = allMainChunks.find(({ name }) => name === INTEGRATIONS_CHUNK)
  if (!chunk) {
    return
  }
  const leaked = collectChunkClosure(chunk, byFileName, false).filter(
    (dep) =>
      dep !== chunk &&
      (FORBIDDEN_UNPACKED_CHUNKS.has(dep.name) ||
        ((dep.name.startsWith(PACKED_BACKEND_LAZY_CHUNK_PREFIX) ||
          dep.name.startsWith(PACKED_LAZY_CHUNK_PREFIX)) &&
          dep.name !== PACKED_BACKEND_AGENT_SESSION_CHUNK))
  )
  if (leaked.length > 0) {
    const detail = getModuleInfo ? describeLeak(chunk, leaked, byFileName, getModuleInfo) : ''
    throw new Error(
      `[main-chunk-budget-guard] "${chunk.fileName}" statically requires ` +
        `${leaked.map((dep) => dep.fileName).join(', ')}. Move the shared module out of that chunk.${detail}`
    )
  }
}

function shortId(id: string): string {
  const marker = id.lastIndexOf('/src/')
  return marker === -1 ? id : id.slice(marker + 1)
}

// Why: the build log is the only place a CI-only chunk failure shows, so name the module edges.
function describeLeak(
  root: OutputChunk,
  leaked: readonly OutputChunk[],
  byFileName: Map<string, OutputChunk>,
  getModuleInfo: GetModuleInfo
): string {
  const parent = new Map<string, string>()
  const queue = [root.fileName]
  while (queue.length > 0) {
    const from = queue.shift()!
    for (const to of byFileName.get(from)?.imports ?? []) {
      if (to !== root.fileName && !parent.has(to)) {
        parent.set(to, from)
        queue.push(to)
      }
    }
  }
  const hops = new Set<string>()
  const lines: string[] = []
  for (const dep of leaked) {
    const path = [dep.fileName]
    while (parent.has(path[0]) && path[0] !== root.fileName) {
      path.unshift(parent.get(path[0])!)
    }
    lines.push(`\n  path to ${dep.fileName}: ${path.join(' -> ')}`)
    for (let i = 0; i + 1 < path.length; i++) {
      hops.add(`${path[i]}\u0000${path[i + 1]}`)
    }
    const modules = Object.entries(dep.modules)
      .sort((a, b) => b[1].renderedLength - a[1].renderedLength)
      .slice(0, MAX_MODULES_PER_CHUNK)
      .map(([id, info]) => `${shortId(id)} (${info.renderedLength}b)`)
    lines.push(
      `\n  modules of ${dep.fileName} (largest ${MAX_MODULES_PER_CHUNK}): ${modules.join(', ')}`
    )
  }
  for (const hop of hops) {
    const [fromName, toName] = hop.split('\u0000')
    const from = byFileName.get(fromName)
    const to = byFileName.get(toName)
    if (!from || !to) {
      continue
    }
    const edges: string[] = []
    for (const id of Object.keys(from.modules)) {
      for (const imported of getModuleInfo(id)?.importedIds ?? []) {
        if (imported in to.modules) {
          edges.push(`${shortId(id)} -> ${shortId(imported)}`)
        }
      }
    }
    const shown = edges.slice(0, MAX_EDGES_PER_HOP)
    lines.push(
      `\n  module edges ${fromName} -> ${toName} (${edges.length}):\n    ${shown.join('\n    ')}`
    )
  }
  return lines.join('')
}
