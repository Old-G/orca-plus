import {
  HQ_WAITING_REPLY_KIND,
  type HqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { HqPlusRouterAnswerView } from './HqPlusRouterAnswer'
import '../../../../../shared/hq-plus-views/hq-plus.css'

const AT = 1800000000000

function answer(change: Partial<HqWaitingReplyRef>) {
  const reply: HqWaitingReplyRef = {
    waitingId: 'w1',
    sessionId: 'chat-1',
    worktreeId: 'repo::/workspace/store',
    project: 'Store',
    question: 'Which phone hours go on the label?',
    askedAt: AT - 3_600_000,
    author: 'Ann',
    replyTs: '1800000000.000100',
    reply: 'Sunday to Thursday, 9:00–17:00. The new label is on the list, can you check it?',
    replyLink: 'https://acme.slack.com/archives/D100/p1800000000000100',
    link: null,
    byHand: true,
    ...change
  }
  return defineFixture({
    width: 640,
    render: () => (
      <div className="hqp-root bg-background p-4 text-foreground">
        <HqPlusRouterAnswerView
          card={{
            reply,
            item: {
              id: 'card-1',
              kind: HQ_WAITING_REPLY_KIND,
              title: 'Ann answered',
              body: null,
              urgency: 'urgent',
              refKind: null,
              refId: null,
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
      </div>
    )
  })
}

export const asked = answer({})
export const noChat = answer({ sessionId: null, worktreeId: null, project: null })
