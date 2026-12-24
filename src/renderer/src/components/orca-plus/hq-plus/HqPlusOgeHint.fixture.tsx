import { useEffect, useState } from 'react'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import type { OgeHint } from '../../../../../shared/oge-hint'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { HqPlusOgeChats } from './HqPlusOgeHint'
import { HqPlusRouterCardView } from './HqPlusRouterCard'
import '../../../../../shared/hq-plus-views/hq-plus.css'

const AT = 1800000000000
const intake: HqIntake = {
  channel: 'D100',
  ts: '1800000000.000100',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
  text: 'The label is on the list, can you check it?',
  links: [],
  files: [],
  permalink: null,
  at: AT,
  repoId: null,
  project: 'Store',
  summary: ''
}

function Stage({ hint, work }: { hint: OgeHint; work?: string }): React.JSX.Element | null {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const runtime = window.api.runtime
    const hints = { 'card-1': hint }
    Reflect.set(window.api, 'runtime', {
      ...runtime,
      call: async () => ({ ok: true, result: { hints } })
    })
    setReady(true)
    return () => {
      Reflect.set(window.api, 'runtime', runtime)
    }
  }, [hint])
  return ready ? (
    <div className="hqp-root bg-background p-4 text-foreground">
      <HqPlusOgeChats value={() => ({ item: null, name: 'Labels for the store' })}>
        <HqPlusRouterCardView
          card={{
            intake,
            item: {
              id: 'card-1',
              kind: HQ_INTAKE_KIND,
              title: 'Ann wrote',
              body: null,
              urgency: 'urgent',
              refKind: null,
              refId: hqIntakeBellItem(intake).refId ?? null,
              actions: [],
              dedupeKey: null,
              createdAt: AT,
              readAt: null,
              doneAt: null,
              doneAction: null,
              ...(work
                ? {
                    engine: {
                      kind: 'oge' as const,
                      members: [{ id: 'card-1', refId: null }],
                      chat: hint.chat,
                      trust: hint.trust,
                      needs: 'unsure' as const,
                      work
                    }
                  }
                : {})
            }
          }}
          now={AT + 60_000}
          onTake={() => {}}
        />
      </HqPlusOgeChats>
    </div>
  ) : null
}

const shot = (hint: OgeHint, work?: string) =>
  defineFixture({ width: 640, render: () => <Stage key={hint.trust} hint={hint} work={work} /> })

export const exact = shot({ trust: 'exact', chat: 'chat-1', name: null })
export const guess = shot({ trust: 'hint', chat: 'chat-1', name: null })
export const unknown = shot({ trust: 'sort', chat: null, name: null })
export const closed = shot({ trust: 'exact', chat: 'chat-1', name: null }, 'Labels for the store')
