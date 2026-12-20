import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useTranslate, useIntlLocale } from '@/i18n/use-translate'
import type { IncomingMode, IncomingReviewResult } from '../../../../../shared/hq-incoming-review'
import { IncomingDecision } from './IncomingDecision'
import { INCOMING_DECIDED, INCOMING_MODE_CHANGED, useIncomingReview } from './use-incoming-review'

type Settings = Extract<IncomingReviewResult, { kind: 'mode' }> & {
  warning?: string
  stats?: {
    accepted: number
    edited: number
    skipped: number
    pending: number
    total?: number
    untouched?: number
    changedTarget?: number
    changedWork?: number
    changedText?: number
    open?: number
    since?: number | null
  }
}

function Stats({ stats }: { stats: NonNullable<Settings['stats']> }) {
  const locale = useIntlLocale()
  const t = useTranslate()
  const lines = [
    [t('auto.hqIncoming.total', 'Received'), stats.total],
    [t('auto.hqIncoming.passed', 'Accepted by a chat'), stats.accepted],
    [t('auto.hqIncoming.untouched', 'As proposed'), stats.untouched],
    [t('auto.hqIncoming.edited', 'With edits'), stats.edited],
    [t('auto.hqIncoming.skipped', 'Skipped'), stats.skipped],
    [t('auto.hqIncoming.pending', 'Awaiting receipt'), stats.pending],
    [t('auto.hqIncoming.openCount', 'Awaiting a decision'), stats.open]
  ] as const
  return (
    <details className="border-t pt-2">
      <summary className="cursor-pointer font-medium">
        {t('auto.hqIncoming.stats', 'Local decisions')}
        {stats.since
          ? ` · ${t('auto.hqIncoming.since', 'since {{date}}', {
              date: new Date(stats.since).toLocaleDateString(locale)
            })}`
          : null}
      </summary>
      <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-2 tabular-nums">
        {lines.map(
          ([label, value]) =>
            typeof value === 'number' && (
              <div key={label} className="contents">
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            )
        )}
      </dl>
      {typeof stats.changedText === 'number' &&
        typeof stats.changedTarget === 'number' &&
        typeof stats.changedWork === 'number' && (
          <p className="mt-1 text-muted-foreground">
            {t(
              'auto.hqIncoming.changes',
              'Text or next step {{text}} · Chat {{chat}} · Task {{work}}. A decision may include several edits.',
              { text: stats.changedText, chat: stats.changedTarget, work: stats.changedWork }
            )}
          </p>
        )}
    </details>
  )
}

export function IncomingModeControl({ onChanged }: { onChanged: () => void }) {
  const request = useIncomingReview()
  const [settings, setSettings] = useState<Settings | null>(null)
  const [error, setError] = useState(false)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const sequence = useRef(0)
  const changing = useRef(false)
  const t = useTranslate()
  const load = useCallback(
    async (mode?: IncomingMode) => {
      if (!request || changing.current) {
        return
      }
      const current = ++sequence.current
      changing.current = !!mode
      setBusy(true)
      try {
        const result = await request(mode ? { type: 'setMode', mode } : { type: 'mode' })
        if (current !== sequence.current) {
          return
        }
        if (result.kind !== 'mode' || (mode && result.mode !== mode)) {
          setError(true)
          return
        }
        setSettings(result)
        setError(false)
        if (mode) {
          window.dispatchEvent(new Event(INCOMING_MODE_CHANGED))
          setOpen(false)
        }
      } catch {
        if (current === sequence.current) {
          setError(true)
        }
      } finally {
        if (current === sequence.current) {
          changing.current = false
          setBusy(false)
        }
      }
    },
    [request]
  )
  useEffect(() => {
    if (!request) {
      return
    }
    const stop = () => {
      sequence.current++
      changing.current = false
    }
    const refresh = () => void load()
    refresh()
    window.addEventListener(INCOMING_DECIDED, refresh)
    window.addEventListener('focus', refresh)
    return () => {
      stop()
      window.removeEventListener(INCOMING_DECIDED, refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [load, request])
  if (!request) {
    return null
  }
  const manual = settings?.mode === 'manual'
  const label =
    error || !settings
      ? t('auto.hqIncoming.mode', 'Incoming messages')
      : manual
        ? t('auto.hqIncoming.manual', 'Manual review')
        : t('auto.hqIncoming.legacy', 'Previous rules')
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value)
        if (value) {
          void load()
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          data-incoming=""
          variant="ghost-muted-inset"
          size="xs"
          className="min-w-0 shrink"
        >
          {(settings?.warning || error) && (
            <TriangleAlert className="size-3.5 text-status-warning-foreground" aria-hidden />
          )}
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3.5" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="scrollbar-sleek max-h-[calc(100vh-1.5rem)] w-80 max-w-[calc(100vw-1.5rem)] overflow-y-auto p-0"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <SecuritySurface>
          <div className="space-y-2 bg-popover p-3 text-xs leading-relaxed text-popover-foreground">
            <strong>{t('auto.hqIncoming.title', 'Incoming messages for agents')}</strong>
            <p>
              {t(
                'auto.hqIncoming.scope',
                'These rules apply to new replies and comments from Slack, ClickUp and GitLab.'
              )}
            </p>
            {settings?.warning && (
              <p role="status" className="text-status-warning-foreground">
                {settings.warning}
              </p>
            )}
            {error || !settings ? (
              <p role="status">
                {busy
                  ? t('auto.hqIncoming.loading', 'Checking…')
                  : t('auto.hqIncoming.modeError', 'The current mode could not be verified.')}
              </p>
            ) : (
              <>
                <p>
                  {manual
                    ? t(
                        'auto.hqIncoming.legacyWarning',
                        'Returning to the previous rules allows automatic delivery of new messages to chats immediately.'
                      )
                    : t(
                        'auto.hqIncoming.manualInfo',
                        'With manual review, you decide in Approve before a chat receives a message.'
                      )}
                </p>
                <p>
                  {t(
                    'auto.hqIncoming.held',
                    'Pending cards still need your decision. No restart is needed.'
                  )}
                </p>
                {settings.stats && <Stats stats={settings.stats} />}
              </>
            )}
            <div className="flex flex-wrap justify-end gap-1">
              <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
                {t('auto.hqIncoming.cancel', 'Cancel')}
              </Button>
              {error || !settings ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void load()}
                >
                  {t('auto.hqIncoming.refresh', 'Refresh')}
                </Button>
              ) : (
                <IncomingDecision
                  key={settings.mode}
                  disabled={busy}
                  onDecide={async () => {
                    await load(manual ? 'legacy' : 'manual')
                    onChanged()
                  }}
                >
                  {manual
                    ? t('auto.hqIncoming.restore', 'Restore previous rules')
                    : t('auto.hqIncoming.enable', 'Enable manual review')}
                </IncomingDecision>
              )}
            </div>
          </div>
        </SecuritySurface>
      </PopoverContent>
    </Popover>
  )
}
