// Custom build (headquarters)
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { SecuritySurface } from '@/components/ui/security-surface'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import type { SlackWatchCommand } from '../../../../../shared/hq-intake-event'

const outcomes = {
  saved: 'Updated the watch list.',
  unavailable: 'Connect Slack on the Mac first.',
  conflict: 'Check the current work and thread. Only one work can watch a thread.',
  confirmed: 'Slack confirmed the reaction.',
  uncertain: 'Reaction unconfirmed. Check Slack before taking further action.'
}

export function HeadquartersSources({
  card,
  reload
}: {
  card: HeadquartersCard
  reload: () => void
}) {
  const [phone, setPhone] = useState(false)
  const [ref, setRef] = useState('')
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState<number | null>(null)
  const { room, result, workId } = card
  const run = window.api.pulseBell.slackWork
  if (!room || !result || !run) {
    return null
  }
  const command = async (
    action: SlackWatchCommand['action'],
    channel: string,
    thread: string,
    event?: number
  ) => {
    setPending(true)
    try {
      const outcome = await run({
        workId,
        room,
        token: result.token,
        channel,
        thread,
        action,
        phone: action === 'watch' && phone,
        event
      })
      setNotice(outcomes[outcome])
      if (outcome === 'saved') {
        setRef('')
        setPhone(false)
      }
      reload()
    } catch {
      setNotice('Could not confirm the change. Refresh before retrying.')
    } finally {
      setConfirm(null)
      setPending(false)
    }
  }
  const match = /^(C[A-Z0-9]{6,}):(\d{9,13}\.\d{6})$/.exec(ref.trim())
  return (
    <SecuritySurface>
      <section className="space-y-2 border-t pt-3 text-xs">
        <details open={!!card.sources?.length}>
          <summary className="cursor-pointer font-semibold">Slack threads</summary>
          <p className="text-muted-foreground">
            Watch new events from the connected bot in this room. Only thread and message IDs,
            counts and times are saved.
          </p>
          {card.sources?.map((s) => (
            <div className="space-y-1" key={JSON.stringify([s.place, s.thread])}>
              <p className="font-mono">
                {s.place} · {s.thread}
              </p>
              <p>
                {s.count} updates {s.phone ? '· Phone alerts on' : ''} ·{' '}
                {s.last ? new Date(s.last).toLocaleString() : 'No events yet'}
              </p>
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() => void command('remove', s.place, s.thread)}
              >
                Stop watching
              </Button>
              {s.reaction ? (
                <p>Reaction · {s.reaction}</p>
              ) : (
                s.event &&
                result.phase === 'accepted' &&
                !result.stale &&
                (s.event === confirm ? (
                  <div className="space-y-1 rounded-md border p-2">
                    <p>
                      Add 👀 as the Slack bot in {s.place} on message {s.lastMessage}? Everyone in
                      the channel can see it.
                    </p>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending}
                      onClick={() => void command('react', s.place, s.thread, s.event ?? undefined)}
                    >
                      Send reaction
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setConfirm(null)}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Button variant="outline" size="sm" onClick={() => setConfirm(s.event)}>
                    React as bot…
                  </Button>
                ))
              )}
            </div>
          ))}
          <label className="flex items-center gap-2">
            <Checkbox checked={phone} onCheckedChange={(value) => setPhone(value === true)} />
            Notify my paired phone for this new watch
          </label>
          <div className="flex gap-2">
            <Input
              aria-label="Channel ID and root timestamp"
              placeholder="C01234567:1234567890.123456"
              value={ref}
              onChange={(e) => setRef(e.target.value)}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={!match || pending}
              onClick={() => {
                if (match) {
                  void command('watch', match[1], match[2])
                }
              }}
            >
              Watch thread
            </Button>
          </div>
          {notice && <p role="status">{notice}</p>}
        </details>
      </section>
    </SecuritySurface>
  )
}
