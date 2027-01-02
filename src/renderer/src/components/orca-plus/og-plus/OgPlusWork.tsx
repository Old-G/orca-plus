import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { OgWork } from './og-plus-work'

const stages = {
  plan: 'План',
  doing: 'В работе',
  checking: 'Проверка',
  works: 'Работает',
  accepted: 'Принято'
}

function Stage({ step }: { step: OgWork['steps'][number] }) {
  const owner = step.group === 'owner'
  const stuck = step.stalled || step.group === 'stuck'
  return (
    <div className="space-y-1.5 text-sm">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <strong className="mr-auto text-sm">{step.title}</strong>
        <span className="text-(--hqp-ice)">
          {step.stage ? stages[step.stage] : 'Этап не записан'}
        </span>
        {(owner || stuck) && (
          <strong className="text-(--hqp-amber)">
            {owner ? 'Нужно решение' : step.stalled ? 'Без движения' : 'Застряло'}
          </strong>
        )}
      </div>

      {step.partial && <p>Осталось · {step.partial}</p>}
      {step.note && <p>{step.note}</p>}
      {step.plan && <p>По плану · {step.plan}</p>}
      {step.evidence && <p className="text-(--hqp-mute)">Проверка · {step.evidence}</p>}
      {owner && <p>Следующий шаг · Проверить отчёт и принять решение</p>}
    </div>
  )
}

export function OgPlusWork({ works }: { works: OgWork[] }) {
  const [expanded, setExpanded] = useState(false)
  const shown = expanded ? works : works.slice(0, 5)
  return (
    <div className="grid min-w-0 gap-3">
      {shown.map((work) => (
        <div key={work.key} className="og-box">
          {work.title !== work.steps[0].title && <h3>{work.title}</h3>}
          <Stage step={work.steps[0]} />
          {work.steps.length > 1 && (
            <details>
              <summary className="cursor-pointer text-xs text-(--hqp-ice)">
                Ещё задач · {work.steps.length - 1}
              </summary>
              {work.steps.slice(1).map((step) => (
                <Stage key={step.key} step={step} />
              ))}
            </details>
          )}
        </div>
      ))}
      {works.length > 5 && (
        <Button variant="outline" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Свернуть дела' : `Показать ещё · ${works.length - 5}`}
        </Button>
      )}
    </div>
  )
}
