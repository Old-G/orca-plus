// Router v3 T4 (owner 03.12): a Router card with no live chat offers «New chat in X» (one project is
// clear) and «HQ dispatcher» (an HQ chat that finds the place itself), the router's pick first.
import { hqRouterNoChatChoice, type HqRouterNoChat } from '../../../../../shared/hq-router-fallback'
import type { HqIntake } from '../../../../../shared/hq-slack-intake'
import type { HqPlusRouterCard } from './hq-plus-router'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { findHqWorktreeId } from '../hq/hq-today-actions'
import { hqSentNote } from '../pulse-bell/hq-route-delivery'
import { sendHqRoutePromptTo } from '../pulse-bell/hq-route-send'

type Where = { worktreeId: string; name: string }

export function projectWhere(repoId: string, name: string): Where | null {
  const worktrees = (useAppStore.getState().worktreesByRepo[repoId] ?? []).filter(
    (worktree) => !worktree.isArchived
  )
  const worktree = worktrees.find((candidate) => candidate.isMainWorktree) ?? worktrees[0]
  return worktree ? { worktreeId: worktree.id, name } : null
}

export function hqWhere(): Where | null {
  const state = useAppStore.getState()
  const worktreeId = findHqWorktreeId(state.settings?.hqPath, state.repos, state.worktreesByRepo)
  return worktreeId ? { worktreeId, name: 'HQ dispatcher' } : null
}

/** The new-chat actions: with no chat to send to, the no-chat pick and the picker; beside one, its project's. */
export function HqPlusRouterNoTarget({
  card,
  busy,
  run,
  onPick,
  prompt,
  beside = false
}: {
  card: HqPlusRouterCard
  busy: boolean
  run: (work: () => Promise<void>) => void
  onPick: () => void
  /** The forward for a chat of this project (null = HQ). */
  prompt: (intake: HqIntake, projectName: string | null) => Promise<string>
  /** The card already offers a chat; a new one in its project is the second choice. */
  beside?: boolean
}): React.JSX.Element {
  const repos = useAppStore((state) => state.repos)
  const hqPath = useAppStore((state) => state.settings?.hqPath)
  const route = card.intake.route
  // Why: a pasted card never passes the poll's no-chat step; its «new» route gets the same pick here (manual only).
  const place = beside && route?.repoId ? route : card.intake
  // The chat of the work is closed: a new one is offered whatever the router said.
  const closed = !!card.item.engine?.work || !!route?.reopen
  const noChat =
    (beside ? null : card.intake.noChat) ??
    (beside ||
    closed ||
    (route?.target === 'new' && (route.how !== 'new-mark' || card.intake.byHand))
      ? hqRouterNoChatChoice(
          [{ repoId: place.repoId, project: place.project }],
          repos.find((repo) => !!hqPath && repo.path === hqPath)?.id ?? null
        )
      : null)
  const start = async (pick: HqRouterNoChat['pick']): Promise<void> => {
    const project = noChat?.project ?? null
    const where =
      pick === 'project' && project ? projectWhere(project.repoId, project.name) : hqWhere()
    if (!where) {
      throw new Error(
        translate('auto.hqPlus.router.noWorkspace', 'That workspace is not open in Orca')
      )
    }
    const forward = await prompt(card.intake, pick === 'project' ? (project?.name ?? null) : null)
    const sent = await sendHqRoutePromptTo({ kind: 'new', ...where }, forward, {
      id: card.item.id,
      refId: card.item.refId
    })
    if (!sent.sent) {
      return
    }
    // Why with the chat: the owner's choice binds the thread and goes into the router's log. A terminal
    // chat has no session id; once its delivery is confirmed the card closes, so a second press cannot
    // start a second chat (Codex r2, r3).
    await window.api.pulseBell.closeIntake(
      card.item.id,
      'sent',
      hqSentNote(sent, `«${where.name}»`),
      sent.sessionId,
      card.item.refId
    )
  }
  const options = noChat
    ? [
        ...(noChat.project ? [{ pick: 'project' as const, label: noChat.project.name }] : []),
        ...(beside && !(closed && !noChat.project) ? [] : [{ pick: 'hq' as const, label: null }])
      ].sort((a, b) => Number(b.pick === noChat.pick) - Number(a.pick === noChat.pick))
    : []
  return (
    <>
      {options.map((option) => (
        <button
          key={option.pick}
          type="button"
          className="hqp-opt"
          data-main={!beside && option.pick === noChat?.pick && !noChat.wait ? 'true' : undefined}
          disabled={busy}
          title={beside ? undefined : noChat?.why}
          onClick={() => run(() => start(option.pick))}
        >
          {option.label
            ? translate('auto.hqPlus.router.newIn', 'New chat in {{project}}', {
                project: option.label
              })
            : translate('auto.hqPlus.router.dispatcher', 'HQ dispatcher')}
        </button>
      ))}
      {beside ? null : (
        <button
          type="button"
          className="hqp-opt"
          data-main={noChat ? undefined : 'true'}
          disabled={busy}
          onClick={onPick}
        >
          {translate('auto.hqPlus.router.pick', 'Pick a chat')}
        </button>
      )}
    </>
  )
}
