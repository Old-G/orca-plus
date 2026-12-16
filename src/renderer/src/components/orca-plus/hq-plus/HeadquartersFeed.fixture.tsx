import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import { HeadquartersFeed, WorkCheckpoint } from './HeadquartersFeed'
import './hq-plus.css'

const card: HeadquartersCard = {
  workId: 'work',
  plan: 'checkout-validation',
  title: 'Order cancellation',
  room: 'work',
  project: 'Store',
  revision: 4,
  lead: 'chat',
  worktreeId: null,
  address: 'store/checkout',
  members: ['chat'],
  state: 'going',
  closed: true,
  review: false,
  goal: 'Release reserved stock on cancellation',
  origin: 'lead',
  at: 1800000000000,
  next: 'T2 · Verify the reservation on staging',
  decision: 'Check with QA before release',
  total: 3,
  finished: 1,
  decisions: [],
  questions: [
    {
      id: 'q',
      title: 'Does cancel release the stock?',
      source: 'Slack',
      open: true,
      pending: true,
      answers: [
        { id: 'first', at: 1799999900000, text: 'No duplicates on retry.', correction: false },
        { id: 'second', at: 1800000000000, text: 'Inventory is still reserved.', correction: true }
      ]
    }
  ]
}
export const morning = defineFixture({
  width: 1160,
  render: () => (
    <div className="flex h-[560px] bg-background text-foreground">
      <HeadquartersFeed
        cards={[
          card,
          {
            ...card,
            workId: 'docs',
            project: 'Help',
            title: 'Refresh the release guide',
            closed: false,
            questions: [],
            next: 'T3 · Verify links',
            finished: 2
          }
        ]}
        current="work"
        notice={null}
        collapsed={false}
        drafts={new Map()}
        onPick={() => {}}
      />
      <div className="w-1/2 border-l">
        <WorkCheckpoint card={card} />
      </div>
    </div>
  )
})
