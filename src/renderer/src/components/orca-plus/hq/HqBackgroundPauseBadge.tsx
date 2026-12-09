// Custom build (claude-background-pause): HQ says when its background work is held off — the selected
// Claude account passed 95% of its week, so automations, Slack/ClickUp/GitLab reading and the nightly
// jobs wait for the reset and then start again by themselves. «Run anyway» turns the pause off by hand
// until that reset; the badge stays, struck through, with «Pause again».
import { useEffect, useState } from 'react'
import { getIntlLocale } from '@/i18n/i18n'
import {
  CLAUDE_BACKGROUND_PAUSE_PERCENT,
  type ClaudeBackgroundPause
} from '../../../../../shared/claude-background-pause'

export function useClaudeBackgroundPause(): ClaudeBackgroundPause | null {
  const [pause, setPause] = useState<ClaudeBackgroundPause | null>(null)
  useEffect(() => {
    const api = window.api?.claudeLimitGuard
    if (!api?.backgroundPause) {
      return
    }
    let live = true
    void api.backgroundPause().then(
      (next) => live && setPause(next),
      () => undefined
    )
    const off = api.onBackgroundPauseChanged((next) => setPause(next))
    return () => {
      live = false
      off()
    }
  }, [])
  // Why: the main process lifts it at the reset too; this keeps a sleeping window from showing it after.
  useEffect(() => {
    if (pause?.resumesAt == null) {
      return
    }
    const wait = pause.resumesAt - Date.now()
    if (wait <= 0) {
      setPause(null)
      return
    }
    const timer = setTimeout(() => setPause(null), Math.min(wait, 2_147_000_000))
    return () => clearTimeout(timer)
  }, [pause])
  return pause
}

export function formatBackgroundResume(resumesAt: number | null): string {
  if (resumesAt === null) {
    return 'the weekly reset'
  }
  return new Date(resumesAt).toLocaleString(getIntlLocale(), {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit'
  })
}

/** The main process's reason, without Electron's «Error invoking remote method …» prefix. */
export function backgroundPauseSaveError(failure: unknown): string {
  const text = failure instanceof Error ? failure.message : String(failure)
  return text.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '')
}

export function HqBackgroundPauseBadge({
  className,
  compact = false
}: {
  className?: string
  /** A narrow header: «Paused · Mon 13:41», the rest in the tooltip. */
  compact?: boolean
}): React.JSX.Element | null {
  const pause = useClaudeBackgroundPause()
  const [busy, setBusy] = useState(false)
  // Why (Codex P2 09.12): a choice the disk refused must not look taken — shown only while the pause it
  // was about is the one on the badge.
  const [error, setError] = useState<{ text: string; pause: string } | null>(null)
  if (!pause) {
    return null
  }
  const until = formatBackgroundResume(pause.resumesAt)
  const off = pause.overridden === true
  const pauseKey = `${pause.accountId}|${pause.resumesAt}|${off}`
  const errorText = error?.pause === pauseKey ? error.text : null
  const api = window.api?.claudeLimitGuard
  const toggle = (): void => {
    if (!api?.setBackgroundPauseOverride || busy) {
      return
    }
    setBusy(true)
    setError(null)
    // Why: the main process broadcasts the new state; this only waits for it.
    void api
      .setBackgroundPauseOverride(!off)
      .catch((failure: unknown) =>
        setError({ text: backgroundPauseSaveError(failure), pause: pauseKey })
      )
      .finally(() => setBusy(false))
  }
  const limit = `Weekly Claude limit ${pause.weeklyPercent}% (pause from ${CLAUDE_BACKGROUND_PAUSE_PERCENT}%).`
  return (
    <span
      className={className}
      role="status"
      data-testid="hq-background-pause"
      data-overridden={off ? 'true' : undefined}
      title={
        off
          ? `${limit} Pause turned off by hand: automations, Slack, ClickUp and GitLab reading and the nightly jobs run. It ends by itself at the reset.`
          : `${limit} Automations, Slack, ClickUp and GitLab reading and the nightly jobs start again by themselves after the reset. Your 👾 marks still reach the router.`
      }
    >
      <span className="hq-bg-pause-text">
        {compact ? `Paused · ${until}` : `Background paused until ${until}`}
      </span>
      {off ? <span className="hq-bg-pause-state"> · off</span> : null}
      {typeof api?.setBackgroundPauseOverride === 'function' ? (
        <button
          type="button"
          className="hq-bg-pause-toggle"
          data-testid="hq-background-pause-toggle"
          disabled={busy}
          onClick={toggle}
        >
          {off ? 'Pause again' : 'Run anyway'}
        </button>
      ) : null}
      {errorText ? (
        <span className="hq-bg-pause-error" role="alert" data-testid="hq-background-pause-error">
          {' '}
          · {errorText}
        </span>
      ) : null}
    </span>
  )
}
