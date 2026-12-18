// Router v3 T4 (owner 03.12): a 👾 with no live chat to go to — the router found none, or the chat it named
// is gone. One project is clear → a new chat in that project (one hop); none or several → the HQ
// dispatcher, an HQ chat that finds the project and the chat itself or becomes the Lead. The card offers
// both with the router's pick first; a fresh 👾 starts it by itself while Claude's limit has room.
// Also the trail every forward carries: where it came from, the work, the chats it went through, and why.
// No runtime imports: the renderer and main both read it.
import type { HqIntake } from './hq-slack-intake'

export type HqRouterNoChatPick = 'project' | 'hq'

export type HqRouterNoChat = {
  /** The router's pick: «new chat in the project» when one project is clear, else the HQ dispatcher. */
  pick: HqRouterNoChatPick
  /** The project for «New chat in X»; null when no project is clear. */
  project: { repoId: string; name: string } | null
  /** Code-written, for the card. */
  why: string
}

/** Default floor of free Claude limit (percent) for starting such a chat without the owner. */
export const HQ_ROUTER_NO_CHAT_MIN_FREE = 40

/**
 * The pick for a message with no live chat. `hints` are the projects the signals point at (the gone
 * chat's, the card's guess); the HQ repo itself never counts as a project.
 */
export function hqRouterNoChatChoice(
  hints: readonly { repoId: string | null; project: string | null }[],
  hqRepoId: string | null
): HqRouterNoChat {
  const named = hints.filter(
    (hint): hint is { repoId: string; project: string | null } =>
      !!hint.repoId && hint.repoId !== hqRepoId
  )
  const repos = [...new Set(named.map((hint) => hint.repoId))]
  if (repos.length === 1) {
    const repoId = repos[0]
    const name = named.find((hint) => hint.project)?.project ?? repoId
    return {
      pick: 'project',
      project: { repoId, name },
      why: `No live chat for it — a new chat in ${name}`
    }
  }
  return {
    pick: 'hq',
    project: null,
    why:
      repos.length > 1
        ? `No live chat for it, and it points at ${repos.length} projects — the HQ dispatcher sorts it out`
        : 'No live chat for it, and no project is clear — the HQ dispatcher sorts it out'
  }
}

/** Whether the router may start it by itself: the free limit is known and above the floor. */
export function hqRouterNoChatMayStart(freePercent: number | null, minFree: number): boolean {
  return freePercent !== null && Number.isFinite(freePercent) && freePercent >= minFree
}

const line = (value: string): string => value.replace(/\s+/g, ' ').trim()

/**
 * The trail a forward carries (item 7, owner 03.12): the work, the chats it already went through and
 * whether they took it, and why this chat. Empty when the card holds none of it.
 */
export function hqRouterTrailLines(intake: Pick<HqIntake, 'route' | 'sent' | 'notMine'>): string[] {
  const route = intake.route
  const passed = [
    ...(intake.notMine ?? []).map(
      (no) =>
        `«${line(no.title ?? no.chat)}» (not theirs${no.reason ? `: ${line(no.reason)}` : ''})`
    ),
    ...(intake.sent ? [`«${line(intake.sent.title ?? intake.sent.chat)}» (sent before)`] : [])
  ]
  return [
    // Why: after a «не моё» the route's reason is the first pick's, not this chat's.
    ...(route?.why
      ? [`Why here: ${intake.notMine?.length ? 'runner-up after «не моё»' : line(route.why)}`]
      : []),
    ...(passed.length > 0 ? [`Went through: ${passed.join(' → ')}`] : [])
  ].map((entry) => `Trail · ${entry}`)
}

/** The turn the HQ dispatcher opens with: the message, and that it finds the place itself. */
export function hqRouterDispatcherPrompt(forward: string): string {
  return [
    forward,
    'Orca+ found no live chat for this message and no single project, so it opened you as the HQ dispatcher.',
    'Find the project and the chat that should carry it (`orca hq sessions --json`, the HQ wiki) and hand it there with `orca chat send`;',
    'no chat fits → start one with `orca agent launch` in that project; several projects → take it on as the Lead.',
    'If Orca+ later tells you to ignore or cancel this message, tell the chat you handed it to to drop this request only; stop a chat only if you started it for this message.',
    'Say in one line where it went.'
  ].join('\n')
}

const text = (raw: object, key: string): string | null => {
  const value: unknown = Reflect.get(raw, key)
  return typeof value === 'string' && value ? value : null
}

/** A stored no-chat pick back, spread into the card; nothing for anything else. */
export function readHqRouterNoChat(raw: unknown): { noChat?: HqRouterNoChat } {
  if (!raw || typeof raw !== 'object') {
    return {}
  }
  const pick: unknown = Reflect.get(raw, 'pick')
  const why = text(raw, 'why')
  const project: unknown = Reflect.get(raw, 'project')
  const repoId = project && typeof project === 'object' ? text(project, 'repoId') : null
  if ((pick !== 'project' && pick !== 'hq') || !why || (pick === 'project' && !repoId)) {
    return {}
  }
  const name = project && typeof project === 'object' ? text(project, 'name') : null
  return { noChat: { pick, project: repoId ? { repoId, name: name ?? repoId } : null, why } }
}

/** The turn a new internal HQ chat opens with for a DM the router is not sure about (DM burst, owner 18.12). */
export function hqRouterDmBurstPrompt(forward: string): string {
  return [
    forward,
    'Orca+ could not tell which chat this direct message belongs to, so it opened you as an internal HQ chat.',
    'Nothing was sent to the author. Work out what they ask (the DM context above is background only),',
    'find the project and the chat that should carry it (`orca hq sessions --json`, the HQ wiki) and hand it there with `orca chat send`,',
    'or take it on yourself. Anything you send to a person still goes through the user’s approval.'
  ].join('\n')
}
