// Router v3 T4 (owner 03.12): a Router card with no live chat offers «New chat in X» (one project is
// clear) and «HQ dispatcher» (an HQ chat that finds the place itself), the router's pick first.
import {
  hqRouterDispatcherPrompt,
  hqRouterNoChatChoice,
  type HqRouterNoChat
} from '../../../../../shared/hq-router-fallback'
import type { HqIntake } from '../../../../../shared/hq-slack-intake'
import type { HqPlusRouterCard } from './hq-plus-router'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { findHqWorktreeId } from '../hq/hq-today-actions'
import { sendHqRoutePromptTo } from '../pulse-bell/hq-route-send'

type Where = { worktreeId: string; name: string }

function projectWhere(repoId: string, name: string): Where | null {
  const worktrees = (useAppStore.getState().worktreesByRepo[repoId] ?? []).filter(
    (worktree) => !worktree.isArchived
  )
  const worktree = worktrees.find((candidate) => candidate.isMainWorktree) ?? worktrees[0]
  return worktree ? { worktreeId: worktree.id, name } : null
}

function hqWhere(): Where | null {
  const state = useAppStore.getState()
  const worktreeId = findHqWorktreeId(state.settings?.hqPath, state.repos, state.worktreesByRepo)
  return worktreeId ? { worktreeId, name: 'HQ dispatcher' } : null
}

/** The card's actions with no chat to send to: the no-chat pick (when the router made one), then the picker. */
export function HqPlusRouterNoTarget({
  card,
  busy,
  run,
  onPick,
  prompt
}: {
  card: HqPlusRouterCard
  busy: boolean
  run: (work: () => Promise<void>) => void
  onPick: () => void
  /** The forward for a chat of this project (null = HQ). */
  prompt: (intake: HqIntake, projectName: string | null) => Promise<string>
}): React.JSX.Element {
  const repos = useAppStore((state) => state.repos)
  const hqPath = useAppStore((state) => state.settings?.hqPath)
  const route = card.intake.route
  // Why: a pasted card never passes the poll's no-chat step; its «new» route gets the same pick here (manual only).
  const noChat =
    card.intake.noChat ??
    (route?.target === 'new' && route.how !== 'new-mark'
      ? hqRouterNoChatChoice(
          [{ repoId: card.intake.repoId, project: card.intake.project }],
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
    const sent = await sendHqRoutePromptTo(
      { kind: 'new', ...where },
      pick === 'hq' ? hqRouterDispatcherPrompt(forward) : forward
    )
    if (!sent.sent) {
      return
    }
    // Why: a terminal opened with no confirmed session is not a chat that took it — the card stays.
    if (!sent.sessionId) {
      throw new Error(
        translate('auto.hqPlus.router.noSession', 'The chat did not confirm it took the message')
      )
    }
    // Why with the chat: the owner's choice binds the thread and goes into the router's log.
    await window.api.pulseBell.closeIntake(
      card.item.id,
      'sent',
      `Sent to «${where.name}»`,
      sent.sessionId
    )
  }
  const options = noChat
    ? [
        ...(noChat.project ? [{ pick: 'project' as const, label: noChat.project.name }] : []),
        { pick: 'hq' as const, label: null }
      ].sort((a, b) => Number(b.pick === noChat.pick) - Number(a.pick === noChat.pick))
    : []
  return (
    <>
      {options.map((option) => (
        <button
          key={option.pick}
          type="button"
          className="hqp-opt"
          data-main={option.pick === noChat?.pick ? 'true' : undefined}
          disabled={busy}
          title={noChat?.why}
          onClick={() => run(() => start(option.pick))}
        >
          {option.label
            ? translate('auto.hqPlus.router.newIn', 'New chat in {{project}}', {
                project: option.label
              })
            : translate('auto.hqPlus.router.dispatcher', 'HQ dispatcher')}
        </button>
      ))}
      <button
        type="button"
        className="hqp-opt"
        data-main={noChat ? undefined : 'true'}
        disabled={busy}
        onClick={onPick}
      >
        {translate('auto.hqPlus.router.pick', 'Pick a chat')}
      </button>
    </>
  )
}
