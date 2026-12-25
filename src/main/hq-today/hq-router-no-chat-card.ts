import type { HqIntake } from '../../shared/hq-slack-intake'
import type { HqRouterStarted } from './hq-router-start-result'

/** The card as the internal HQ review takes it: no guessed chat or project. */
export function triageCard(card: HqIntake): HqIntake {
  const route = card.route
  if (!route) {
    return card
  }
  return {
    ...card,
    noChat: { pick: 'hq', project: null, why: 'No confirmed chat. HQ will check the request.' },
    route: {
      ...route,
      target: 'new',
      level: 'new',
      targetTitle: null,
      worktreeId: null,
      repoId: null,
      project: null,
      askFirst: undefined,
      manual: undefined,
      why: 'HQ review before choosing a project or preparing a reply'
    }
  }
}

/** The card under the project whose lead got it. */
export function placedIn(card: HqIntake, project: HqRouterStarted['project']): HqIntake {
  if (!project || !card.route) {
    return card
  }
  const { repoId, name } = project
  const offered = card.route.projects?.filter((entry) => entry.repoId === repoId)
  const projects = offered?.length ? offered : undefined
  return {
    ...card,
    repoId,
    project: name,
    route: { ...card.route, repoId, project: name, projects, why: 'Verified project lead' }
  }
}
