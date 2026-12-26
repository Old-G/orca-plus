import { SLACK_TOKEN_DROPPED, SlackApiError } from './slack-request'

/** Saves and removals of one Slack credential, one after another: a connect the owner started before he
 *  pressed Remove must not bring the credential back when its checks end later. */
export function createSlackCredentialTurns() {
  let removals = 0
  let last: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const next = last.then(run)
    last = next.catch(() => undefined)
    return next
  }
  return {
    /** Call when a connect starts; the returned function saves, or throws once a removal came meanwhile. */
    beginConnect(): (save: () => Promise<void>) => Promise<void> {
      const startedAt = removals
      const assertNotRemoved = (): void => {
        if (removals !== startedAt) {
          throw new SlackApiError(SLACK_TOKEN_DROPPED)
        }
      }
      return (save) =>
        inTurn(async () => {
          assertNotRemoved()
          await save()
          // A removal pressed during the save runs next and clears what was just written.
          assertNotRemoved()
        })
    },
    remove(clear: () => Promise<void>): Promise<void> {
      removals += 1
      return inTurn(clear)
    }
  }
}
