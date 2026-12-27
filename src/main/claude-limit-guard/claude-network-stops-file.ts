// Custom build (claude-network-continue): the network stops on disk, so an app restart keeps the wait.
import { readFileSync } from 'node:fs'
import { writeFileAtomically } from '../filesystem/atomic-file-publication'
import type { ClaudeNetworkStopsFile, ClaudeNetworkStopsSaved } from './claude-network-stops'

function isSavedStop(entry: unknown): entry is ClaudeNetworkStopsSaved['stops'][number] {
  if (!Array.isArray(entry) || typeof entry[0] !== 'string') {
    return false
  }
  const stop = entry[1]
  return (
    (stop?.kind === 'terminal' || stop?.kind === 'native-chat') &&
    typeof stop.key === 'string' &&
    Number.isFinite(stop.stoppedAt)
  )
}

function isSavedCount(entry: unknown): entry is ClaudeNetworkStopsSaved['sentInRow'][number] {
  return Array.isArray(entry) && typeof entry[0] === 'string' && Number.isInteger(entry[1])
}

function readSaved(filePath: string): ClaudeNetworkStopsSaved | null {
  try {
    const saved = JSON.parse(readFileSync(filePath, 'utf8'))
    return Array.isArray(saved?.stops) && Array.isArray(saved?.sentInRow)
      ? {
          stops: saved.stops.filter(isSavedStop),
          sentInRow: saved.sentInRow.filter(isSavedCount)
        }
      : null
  } catch {
    // Missing or damaged: nothing was waiting.
    return null
  }
}

export function createClaudeNetworkStopsFile(filePath: string): ClaudeNetworkStopsFile {
  return {
    load: () => readSaved(filePath),
    save: (saved) => {
      try {
        writeFileAtomically(filePath, `${JSON.stringify(saved)}\n`)
      } catch (error) {
        console.warn('[claude-limit-guard] could not save the network stops:', error)
      }
    }
  }
}
