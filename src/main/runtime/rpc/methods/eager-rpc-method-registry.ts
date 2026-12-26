import { STATUS_METHODS } from './host-management/status'
import { SIDEBAR_INPUT_METHODS } from './sidebar-inputs/sidebar-inputs'
import { CLIENT_EVENT_METHODS } from './client-events/client-events'
import {
  LAYOUT_APPLY_METHODS,
  LAYOUT_VIEW_REPORT_METHODS,
  WORKSPACE_LAYOUT_METHODS
} from './workspace-layout/workspace-layout'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import type { LazyRpcMethodGroup } from '../lazy-rpc-method-group'
import { DEFAULT_LAZY_RPC_METHOD_GROUPS } from './lazy-rpc-method-groups'
import { PULSE_METHODS } from './pulse'
import { HQ_PROJECTS_METHODS } from './hq-projects'
import { HQ_SHOWN_CHATS_METHODS } from './hq-shown-chats-method'
import { HQ_OGE_HINTS_METHODS } from './hq-oge-hints-method'
import { HQ_OWNER_ASKS_METHODS } from './hq-owner-asks-method'
import { WEB_PUSH_METHODS } from './web-push'
import { HQ_CLICKUP_REVIEW_METHODS } from './hq-clickup-review'
import { HQ_JOURNAL_METHODS } from './hq-journal'
import { HQ_PLUS_PHONE_METHODS } from './hq-plus-phone'
import { HQ_CARD_PARTS_METHODS } from './hq-card-parts'
import { HQ_CARD_TO_PROJECT_METHODS } from './hq-card-to-project'
import { HQ_JOB_METHODS } from './hq-jobs'
import { HQ_PEOPLE_METHODS } from './hq-people'
import { HQ_LEDGER_METHODS } from './hq-ledger'
import { HQ_CHAT_LINK_METHODS } from './hq-chat-links'
import { HQ_BRAIN_METHODS } from './hq-brain'

export { DEFAULT_LAZY_RPC_METHOD_GROUPS }

export const EAGER_CORE_RPC_METHODS = [...STATUS_METHODS] as const

export const EAGER_SERVICE_RPC_METHODS = [
  ...WORKSPACE_LAYOUT_METHODS,
  // Register main-owned layout commands.
  ...LAYOUT_APPLY_METHODS,
  ...LAYOUT_VIEW_REPORT_METHODS,
  ...CLIENT_EVENT_METHODS,
  // Switch point: a window-fed build publishes no sidebar input.
  ...(ORCA_SIDEBAR_INPUTS_IS_MAIN ? SIDEBAR_INPUT_METHODS : []),
  ...PULSE_METHODS,
  ...HQ_PROJECTS_METHODS,
  ...HQ_SHOWN_CHATS_METHODS,
  ...HQ_OGE_HINTS_METHODS,
  ...HQ_OWNER_ASKS_METHODS,
  ...WEB_PUSH_METHODS,
  ...HQ_CLICKUP_REVIEW_METHODS,
  ...HQ_JOURNAL_METHODS,
  ...HQ_PLUS_PHONE_METHODS,
  ...HQ_CARD_TO_PROJECT_METHODS,
  ...HQ_CARD_PARTS_METHODS,
  ...HQ_JOB_METHODS,
  ...HQ_PEOPLE_METHODS,
  ...HQ_LEDGER_METHODS,
  ...HQ_CHAT_LINK_METHODS,
  ...HQ_BRAIN_METHODS
] as const

export const EAGER_RPC_METHODS = [...EAGER_CORE_RPC_METHODS, ...EAGER_SERVICE_RPC_METHODS] as const

export const DEFAULT_RPC_DISPATCH_CONFIG: {
  readonly methods: typeof EAGER_RPC_METHODS
  readonly lazyGroups: readonly LazyRpcMethodGroup[]
} = {
  methods: EAGER_RPC_METHODS,
  lazyGroups: DEFAULT_LAZY_RPC_METHOD_GROUPS
}
