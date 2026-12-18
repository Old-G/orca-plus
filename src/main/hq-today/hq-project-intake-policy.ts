import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { HqIntake } from '../../shared/hq-slack-intake'

/** A checkout cannot opt its owner into automatic work. Unconfigured rooms keep the HQ-only path. */
export function projectIntakeEnabled(
  settings: { hqPath?: string | null; hqRouterNoChatAuto?: boolean },
  room: string,
  card: HqIntake,
  file = join(homedir(), '.config', 'orca-plus', 'project-intake.json')
): boolean {
  if (!settings.hqPath || settings.hqRouterNoChatAuto === false) {
    return false
  }
  if (settings.hqRouterNoChatAuto && !card.via && !card.pasted && card.channel !== 'clickup') {
    return true
  }
  try {
    const policy = JSON.parse(readFileSync(file, 'utf8'))
    return (
      policy?.hqPath === settings.hqPath &&
      Array.isArray(policy.autoLeadRooms) &&
      policy.autoLeadRooms.includes(room)
    )
  } catch {
    return false
  }
}
