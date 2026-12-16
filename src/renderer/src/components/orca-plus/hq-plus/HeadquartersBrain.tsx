// Custom build (headquarters)
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { BrainStep } from '../../../../../shared/hq-brain-step'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'

export function HeadquartersBrain({ card }: { card: HeadquartersCard }) {
  const [result, setResult] = useState<BrainStep | null | undefined>()
  const [pending, setPending] = useState(false)
  const read = window.api.pulseBell.brainStep
  const { room } = card
  const linked = card.questions.filter((q) => q.clickupTask)
  if (!read || !room || card.review || !linked.length) {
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
