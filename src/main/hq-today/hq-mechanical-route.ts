import type { HqRoute } from '../../shared/hq-router'

/** A chat suggestion the code can tell without a model: the router's route shape, asked first. */
export function hqMechanicalRoute(
  target: { chat: string; title: string | null; project: string | null },
  why: string
): HqRoute {
  return {
    target: target.chat,
    targetTitle: target.title,
    repoId: null,
    project: target.project,
    level: 'worker',
    how: 'ref',
    why,
    auto: false,
    askFirst: true,
    alternatives: [],
    confidence: null,
    model: null
  }
}
