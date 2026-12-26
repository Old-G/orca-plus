import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import type { HqCardPart, HqProjectLeadState } from '../../../../../shared/hq-send-to-project'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { HqPlusRouterCardView } from './HqPlusRouterCard'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'

const AT = 1800000000000
const project = (slug: string, name: string) => ({ slug, name, repoId: slug, share: null })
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
  project: 'Acme',
  summary: '',
  route: {
    target: 'label-chat',
    targetTitle: 'Label check',
    repoId: null,
    project: 'Acme',
    level: 'worker',
    how: 'model',
    why: 'The same label was discussed here',
    auto: false,
    alternatives: [],
    confidence: 0.62,
    model: 'model',
    projects: [project('acme', 'Acme'), project('store', 'Store'), project('docs', 'Docs')]
  }
}

function card(state: HqProjectLeadState, parts?: HqCardPart[], press: string[] = []) {
  return defineFixture({
    width: 640,
    setup: () => {
      const { pulseBell } = window.api
      const projectLeadStates: typeof pulseBell.projectLeadStates = async () => [state]
      Reflect.set(window.api, 'pulseBell', { ...pulseBell, projectLeadStates })
      // Why: the web client's stand-in answers any name, but a spread copies none of them.
      Reflect.set(window.api.pulseBell, 'sendIntakeToProject', async () => {})
      Reflect.set(window.api.pulseBell, 'sendIntakeToProjects', async () => {})
      Reflect.set(window.api.pulseBell, 'intakeCardParts', async () =>
        parts ? { state: 'parts', parts } : null
      )
    },
    render: () => {
      const shown: HqIntake = parts ? { ...intake, deliveryPending: true } : intake
      const bell = hqIntakeBellItem(shown)
      return (
        <div className="hq-plus hqp-root bg-background p-4 text-foreground">
          <HqPlusRouterCardView
            card={{
              intake: shown,
              item: {
                id: `card-${state.state}`,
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
        </div>
      )
    },
    interact: async (frame) => {
      const deadline = performance.now() + 5_000
      while (!frame.textContent?.match(/lead|: sent/) && performance.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      for (const name of press) {
        const buttons = [...frame.querySelectorAll('button')]
        buttons.find((one) => one.textContent === name)?.click()
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
  })
}

export const open = card({ slug: 'acme', state: 'open', sessionId: 'lead' })
export const fresh = card({ slug: 'acme', state: 'new' })
export const several = card({
  slug: 'acme',
  state: 'blocked',
  reason: 'several-leads',
  error: 'the project has several open leads.',
  leads: [
    { sessionId: 'lead-1', name: 'acme/lead-label' },
    { sessionId: 'lead-2', name: 'acme/lead-print' }
  ]
})
export const marking = card({ slug: 'acme', state: 'new' }, undefined, [
  'several…',
  '→ Acme',
  '→ Docs'
])
export const partly = card({ slug: 'acme', state: 'new' }, [
  { slug: 'acme', name: 'Acme', state: 'sent' },
  { slug: 'store', name: 'Store', state: 'waiting' },
  {
    slug: 'docs',
    name: 'Docs',
    state: 'stopped',
    error: 'the project has several open leads.',
    leads: [
      { sessionId: 'lead-1', name: 'docs/lead-label' },
      { sessionId: 'lead-2', name: 'docs/lead-print' }
    ]
  }
])
