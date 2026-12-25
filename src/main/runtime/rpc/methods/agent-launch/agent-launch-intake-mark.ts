// Custom build (hq-intake-light): the light-start mark of a launch, kept with the chat.
import { HQ_INTAKE_CHAT_SESSION_OPTION } from '../../../../../shared/hq-intake-light'

export type IntakeMarkStore = {
  markIntake: (sessionId: string, at: number) => void
  clearIntake: (sessionId: string) => void
  isIntake: (sessionId: string) => boolean
}

/** Runs `create` with the mark kept before the process starts; a refused or failed create takes back
 *  a mark it added. A store that cannot be written leaves the chat full and never fails the launch. */
export async function createKeepingIntakeMark<T extends { ok: boolean }>(
  pulse: () => IntakeMarkStore,
  sessionId: string,
  options: Readonly<Record<string, unknown>> | undefined,
  create: () => Promise<T>
): Promise<T> {
  if (options?.[HQ_INTAKE_CHAT_SESSION_OPTION] !== '1') {
    return create()
  }
  let added = false
  try {
    if (!pulse().isIntake(sessionId)) {
      pulse().markIntake(sessionId, Date.now())
      added = true
    }
  } catch (error) {
    console.warn('[hq-intake-light] mark not kept; the chat starts full', error)
  }
  let created: T | undefined
  try {
    created = await create()
    return created
  } finally {
    if (added && !created?.ok) {
      try {
        pulse().clearIntake(sessionId)
      } catch (error) {
        console.warn('[hq-intake-light] mark of a refused launch not removed', error)
      }
    }
  }
}
