import { hqRouterChats, routerWorkSession } from './hq-router-chats'
import { chatsStillScoped } from './hq-router-guard'
import { scopedPage, type RouterPlace } from './hq-router-scope'
import { readHqRouterScope } from './hq-router-source'
import { taskProjects } from './hq-router-work'
import { listHqProjectPages } from '../hq-project-pages/hq-project-pages'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export async function hqRouterGuessContext(
  runtime: OrcaRuntimeService,
  hqPath: string | null | undefined,
  place: RouterPlace,
  draft: { text: string; links: string[] },
  withChats: boolean
) {
  const scope = await readHqRouterScope(runtime, hqPath, place)
  if (!hqPath || !scope) {
    return null
  }
  const waitings = runtime.pulseRouter().roomWaitings(scope, place.authorSlackId, Date.now())
  const { tasks, projects } = taskProjects(draft, waitings)
  const project = projects.length === 1 ? projects[0] : scope.placeProject
  if (
    tasks.length > 1 ||
    projects.length > 1 ||
    (scope.placeProject && project !== scope.placeProject)
  ) {
    return null
  }
  const pages = (await listHqProjectPages(hqPath)).filter((page) => scopedPage(scope, page))
  const fixed = tasks.length > 0 || !!scope.watchedLead
  const named = project ? pages.find((page) => page.slug.toLowerCase() === project) : null
  const chats =
    withChats && !fixed
      ? hqRouterChats(runtime, Date.now(), null, null, null, scope).slice(0, 25)
      : []
  const questions = waitings.flatMap((w) => {
    if (!w.title || !w.chat) {
      return []
    }
    const session = withChats ? null : runtime.pulseGetSession(w.chat)
    const chat = withChats
      ? chats.find((c) => c.sessionId === w.chat)
      : session && routerWorkSession(runtime, scope, session)
        ? session
        : null
    return chat?.project?.toLowerCase() === w.project.toLowerCase()
      ? [{ title: w.title, project: w.project, sessionId: w.chat }]
      : []
  })
  return {
    pages: async () => pages,
    authorProjects: () => questions.map((w) => w.project),
    channelProject: async () => scope.placeProject,
    current: async () =>
      (await readHqRouterScope(runtime, hqPath, place))?.key === scope.key &&
      chatsStillScoped(runtime, scope, chats),
    fixed,
    project: named?.slug ?? project,
    repoId: named?.repoId ?? null,
    chats,
    questions
  }
}
