// Custom build (T6 router v3, owner 03.12): a chat started by another chat — `orca agent launch --focus`,
// `orca worktree create --activate` from a Lead, a handoff or a worker — appears in the chat list but never
// takes the owner's selection, open chat, list scroll or input focus. Only the owner's own hand (a terminal
// the owner typed the command in, a click, his «New chat» button) moves what he is looking at.
import { readInjectedAgentSessionId } from '../agent-session/lifecycle/launch/agent-session-caller-env'

type Env = Readonly<Record<string, string | undefined>>

/** True when this CLI runs inside an agent chat rather than the owner's own terminal. */
export function launchedByAgentChat(env: Env = process.env): boolean {
  // Why: native chats carry their session id; a Claude Code or Codex TUI in a terminal pane (whose env
  // the pty strips of that id) marks its own commands with CLAUDECODE=1 / CODEX_THREAD_ID. The owner's
  // shell has none of them.
  return (
    readInjectedAgentSessionId(env) !== undefined ||
    env.CLAUDECODE === '1' ||
    Boolean(env.CODEX_THREAD_ID?.trim())
  )
}

/** `--focus` shows the new chat only when the owner typed it; from a chat it stays in the background. */
export function agentLaunchPresentation(
  focusAsked: boolean,
  env: Env = process.env
): 'focused' | 'background' {
  return focusAsked && !launchedByAgentChat(env) ? 'focused' : 'background'
}

type WorktreeCreateActivation = {
  activate: boolean
  runHooks: boolean
  setupDecision?: 'run'
}

/** `--activate` / `--run-hooks` from a chat: setup still runs, the owner's window does not move. */
export function worktreeCreateActivation(
  asked: { activate: boolean; runHooks: boolean },
  env: Env = process.env
): WorktreeCreateActivation {
  const activate = asked.activate || asked.runHooks
  if (!activate || !launchedByAgentChat(env)) {
    return { activate, runHooks: asked.runHooks }
  }
  // Why: on the host runHooks also activates; setupDecision 'run' keeps the setup without it
  // (the same split paired creates use, agent-launch-worktree-creation.ts withoutHostActivation).
  return { activate: false, runHooks: false, ...(asked.runHooks ? { setupDecision: 'run' } : {}) }
}
