// Custom build (hq-plus-views): the Mac's words, icons and controls for the shared Approve card.
import {
  ArrowRightLeft,
  ExternalLink,
  MessagesSquare,
  TriangleAlert,
  Waypoints
} from 'lucide-react'
import type {
  HqPlusApproveControls,
  HqPlusApproveWords
} from '../../../../../shared/hq-plus-views/hq-plus-approve-controls'
import { formatRelativeTime } from '@/components/activity/threads/activity-thread-presentation'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'

export const outgoingApprovalControls: HqPlusApproveControls = {
  icons: {
    warning: TriangleAlert,
    open: ExternalLink,
    work: Waypoints,
    threads: MessagesSquare,
    move: ArrowRightLeft
  },
  Button,
  Textarea,
  Checkbox
}

/** Read while drawing: the language can change under an open card. */
export function outgoingApprovalWords(): HqPlusApproveWords {
  return {
    ago: formatRelativeTime,
    approve: translate('auto.pulseBell.action.approve', 'Approve'),
    edit: translate('auto.pulseBell.action.edit', 'Edit'),
    reject: translate('auto.pulseBell.action.reject', 'Reject'),
    sendEdited: translate('auto.outgoingApproval.sendEdited', 'Send edited'),
    cancelEdit: translate('auto.outgoingApproval.cancelEdit', 'Cancel'),
    editLabel: translate('auto.outgoingApproval.editLabel', 'Text to send'),
    movedUnderPointer: translate(
      'auto.outgoingApproval.movedUnderPointer',
      'The card moved under the pointer — nothing was sent. Point at the button you want and click again.'
    ),
    wrongChannel: (names) =>
      translate(
        'auto.outgoingApproval.wrongChannel',
        '{{space}} does not use {{channel}} — this goes out from the {{channel}} connected to Orca+.',
        names
      ),
    source: translate('auto.outgoingApproval.source', 'What came in'),
    sourceOpen: translate('auto.outgoingApproval.sourceOpen', 'Open the message'),
    always: translate('auto.outgoingApproval.always', 'Always for this (30 days)'),
    alwaysTo: (name) =>
      translate(
        'auto.outgoingApproval.alwaysTo',
        'Always for this (30 days) · {{name}} — Approve sends the next ones without a card',
        { name }
      ),
    work: translate('auto.outgoingApproval.work', 'Work:'),
    workChoices: translate(
      'auto.outgoingApproval.workChoices',
      'The work an answer to this message goes to'
    ),
    workSuggested: translate('auto.outgoingApproval.workSuggested', 'suggested'),
    threads: translate('auto.outgoingApproval.threads', 'Threads this chat already has here'),
    intoThread: translate('auto.outgoingApproval.intoThread', 'Into a thread:'),
    moveToTask: (id) =>
      translate('auto.outgoingApproval.moveToTask', 'Ask in {{value0}} instead', { value0: id }),
    moveToSlack: translate('auto.outgoingApproval.moveToSlack', 'Send in Slack instead')
  }
}
