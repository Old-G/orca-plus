import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseBoardLabels } from '../../shared/hq-project-key'

export { parseBoardLabels, type BoardLabels } from '../../shared/hq-project-key'

export async function readBoardLabels(root: string | null | undefined, room: string | null) {
  if (!root) {
    return undefined
  }
  try {
    const text = await readFile(join(root, 'board-projects.json'), 'utf8')
    return parseBoardLabels(JSON.parse(text), room)
  } catch {
    return undefined
  }
}
