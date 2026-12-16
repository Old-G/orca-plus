// Custom build (headquarters)
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { BrainStep } from '../../../../../shared/hq-brain-step'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'

export function HeadquartersBrain({ card }: { card: HeadquartersCard }) {
  const [result, setResult] = useState<BrainStep | null | undefined>()
  const [pending, setPending] = useState(false)
  const read = window.api.pulseBell.brainStep
  const { room } = card
  const linked = card.questions.filter((q) => q.clickupTask)
  const [available, setAvailable] = useState<string | null>(null)
  const checkRoom = linked.length && !card.review ? room : null
  useEffect(() => {
    let current = true
    if (checkRoom) {
      void window.api.pulseBell
        .brainAvailable?.(checkRoom)
        .then((ok) => {
          if (current && ok) {
            setAvailable(checkRoom)
          }
        })
        .catch(() => undefined)
    }
    return () => {
      current = false
    }
  }, [checkRoom])
  if (!read || !room || available !== room || card.review || !linked.length) {
    return null
  }
  return (
    <div className="space-y-2 border-t pt-3 text-xs">
      <strong>Brain · Assigned tasks</strong>
      {linked.map((q) => (
        <Button
          key={q.id}
          disabled={pending}
          size="sm"
          variant="outline"
          onClick={() => {
            setPending(true)
            setResult(undefined)
            void read(room, card.workId, q.id, 0)
              .then(setResult, () => setResult(null))
              .finally(() => setPending(false))
          }}
        >
          Check ClickUp · {q.clickupTask}
        </Button>
      ))}
      {result === null && <p>Unavailable for this work login or assignment.</p>}
      {result && linked.some((q) => q.clickupTask === result.task) && (
        <div>
          <p>
            {result.task} · {result.status} · {result.state}
          </p>
          <p>
            Verify step {result.step} · {result.action}
          </p>
          <p>
            Hub {result.flow.slice(0, 8)} · {new Date(result.readAt).toLocaleString()} · Approval
            unassessed
          </p>
        </div>
      )}
    </div>
  )
}
