import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { hqPlusLook } from '../../../../../shared/hq-plus-kinds'
import {
  HQ_PERMISSION_JOURNAL_SOURCE,
  HQ_PERMISSION_RESEND_SOURCE
} from '../../../../../shared/pulse-permission'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { HqPlusCardView } from './HqPlusCard'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'

function permissionCard(source: string, sessionId: string | null): HqPlusCard {
  const at = 1800000000000
  const where = { at, room: 'work', project: 'store', address: null, sessionId }
  return {
    ...where,
    kind: 'card',
    id: `${source}:${sessionId}`,
    type: 'approve',
    title: 'Permission: Help Desk: edit (code)',
    body: 'The answer about returns names 14 days, the rule says 30.\n\nFix the rule’s example and open a merge request.',
    open: true,
    done: null,
    job: null,
    inbox: null,
    report: null,
    entry: {
      ...where,
      id: 'entry',
      workspace: 'work',
      kind: 'approve.request',
      personId: null,
      title: 'Permission: Help Desk: edit (code)',
      body: null,
      needs: 'owner:approve',
      status: 'open',
      replyTo: null,
      refKind: 'draft',
      refId: 'draft-1',
      links: [],
      source,
      dedupeKey: null
    }
  }
}

function jobCard(): HqPlusCard {
  return {
    ...permissionCard('job', null),
    id: 'job-card',
    type: 'move',
    job: 'fail-digest',
    title: 'fail-digest: two runs failed',
    body: 'Two nightly runs failed.\nLook into them today?'
  }
}

const shot = (source: string, sessionId: string | null, card = permissionCard(source, sessionId)) =>
  defineFixture({
    width: 360,
    render: () => {
      return (
        <div className="hq-plus hqp-root bg-background p-3 text-foreground">
          <HqPlusCardView
            card={card}
            look={hqPlusLook(card)}
            flash={false}
            hqPath={null}
            hqWorktreeId={null}
            when="12:00"
            threadLabel={null}
            onThread={null}
            chat={sessionId ? { item: null, name: 'Store lead' } : null}
            onOpenChat={sessionId ? () => {} : null}
            onOpenLink={() => {}}
            onOpenReport={() => {}}
            onNotNow={() => {}}
            onChanged={() => {}}
            expanded
            onExpand={() => {}}
            onToWork={null}
          />
        </div>
      )
    }
  })

export const asked = shot(HQ_PERMISSION_JOURNAL_SOURCE, 'chat-1')
export const resend = shot(HQ_PERMISSION_RESEND_SOURCE, 'chat-1')
export const noChat = shot(HQ_PERMISSION_JOURNAL_SOURCE, null)
export const job = shot('job', null, jobCard())
