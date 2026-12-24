import { Toaster } from '@/components/ui/sonner'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import { defineFixture } from '../../../component-fixtures/component-fixture'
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
  summary: '',
  taken: { chat: 'closed-chat', title: 'Store labels', at: AT, report: null }
}
const bell = hqIntakeBellItem(intake)

/** A 👾 on a message whose chat is closed, after «Open chat» found nothing to show. */
export const chatGone = defineFixture({
  width: 640,
  render: () => (
    <div className="hqp-root relative h-[260px] bg-background p-4 text-foreground [transform:translateZ(0)]">
      <HqPlusRouterCardView
        card={{
          intake,
          item: {
            id: 'taken-1',
            kind: HQ_INTAKE_KIND,
            title: bell.title,
            body: bell.body ?? null,
            urgency: 'normal',
            refKind: null,
            refId: bell.refId ?? null,
            actions: [],
            dedupeKey: null,
            createdAt: AT,
            readAt: null,
            doneAt: null,
            doneAction: null
          }
        }}
        now={AT + 60_000}
        onTake={() => {}}
      />
      <Toaster toastOptions={{ duration: Number.POSITIVE_INFINITY }} />
    </div>
  ),
  interact: async (frame) => {
    const open = [...frame.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === 'Open chat'
    )
    open?.click()
    await new Promise((resolve) => setTimeout(resolve, 1_500))
  }
})
