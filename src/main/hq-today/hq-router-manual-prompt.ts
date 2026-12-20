import type { HqIntake } from '../../shared/hq-slack-intake'
import { hqRouterTrailLines } from '../../shared/hq-router-fallback'
import { hqRouterDmContextForwardLines } from '../../shared/hq-router-dm-context'
/** Old card hints can outlive the projects, reports and DMs they were derived from. */
export function manualRouterPrompt(prompt: string, card: HqIntake): string {
  const trail = hqRouterTrailLines(card).join('\n')
  const dm = hqRouterDmContextForwardLines(card.route?.dmContext).join('\n')
  const remove = (text: string, part: string) => {
    const index = part ? text.lastIndexOf(`\n${part}\n`) : -1
    return index < 0 ? text : text.slice(0, index) + text.slice(index + part.length + 1)
  }
  return remove(remove(prompt, dm), trail)
}
