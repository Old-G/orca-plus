// Custom build (board-on-phone): which room a project and its repo belong to, for the Mac's and the phone's board.
import type { HqProjectPage } from '../../../../../shared/hq-project-pages'
import type { HqSpace } from '../../../../../shared/hq-spaces'

/** Each project's room: the rooms' own lists win over the rooms of its journal rows. */
export function hqPlusRoomOfProject(
  spaces: readonly HqSpace[],
  activity: readonly { workspace: string; project: string }[]
): Map<string, string> {
  const slugs = new Set(spaces.map((space) => space.slug))
  const rooms = new Map<string, string>()
  // Why: a room's projects.yaml may name fewer projects than its journal rows place there.
  for (const row of activity) {
    if (slugs.has(row.workspace)) {
      rooms.set(row.project, row.workspace)
    }
  }
  for (const space of spaces) {
    for (const project of space.projects) {
      rooms.set(project, space.slug)
    }
  }
  return rooms
}

export function hqPlusRoomOfRepo(
  pages: readonly HqProjectPage[],
  spaces: readonly HqSpace[],
  roomOfProject: ReadonlyMap<string, string>
): Map<string, string> {
  const rooms = new Map<string, string>()
  for (const page of pages) {
    const room = roomOfProject.get(page.slug)
    if (room) {
      rooms.set(page.repoId, room)
    }
  }
  for (const space of spaces) {
    for (const id of space.repoIds) {
      rooms.set(id, space.slug)
    }
  }
  return rooms
}
