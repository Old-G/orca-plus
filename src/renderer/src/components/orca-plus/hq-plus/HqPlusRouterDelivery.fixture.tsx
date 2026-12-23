import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { HqPlusRouterCard } from './hq-plus-router'
import { HqPlusRouterCardView } from './HqPlusRouterCard'
import '../../../../../shared/hq-plus-views/hq-plus.css'

const AT = 1800000000000
const base: HqIntake = {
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
  route: {
    target: 'lead',
    targetTitle: 'Store lead',
    repoId: null,
    project: 'Store',
    level: 'lead',
    how: 'thread',
    why: 'Ann answers a question this chat asked',
    auto: false,
    alternatives: [],
    confidence: null,
    model: null
  }
}

let cards = 0

function cardOf(id: string, pending: boolean): HqPlusRouterCard {
  const intake: HqIntake = { ...base, ...(pending ? { deliveryPending: true } : {}) }
  const bell = hqIntakeBellItem(intake)
  return {
    intake,
    item: {
      id,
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
  }
}

type Outcome = 'waiting' | 'taken' | 'refused'
type Bell = typeof window.api.pulseBell
type Sends = { fresh: number; checks: number }

/** The real card and the real send over a stand-in main process: one pending answer, then the outcome. */
function Stage({ outcome, sends }: { outcome: Outcome; sends: Sends }): React.JSX.Element {
  const [card, setCard] = useState<HqPlusRouterCard | null>(null)
  const [closed, setClosed] = useState(false)
  useEffect(() => {
    const bridge = window.api.pulseBell
    // Why: the page is reused, and a send under way holds its card.
    const id = `card-${(cards += 1)}`
    const sendToChat: Bell['sendToChat'] = async (_chat, _prompt, chosen) => {
      // Why: an earlier capture's send keeps asking through whatever bridge is there now.
      if (chosen?.id !== id) {
        return new Promise(() => {})
      }
      if (!chosen?.check) {
        sends.fresh += 1
        setCard(cardOf(id, true))
      } else {
        sends.checks += 1
        if (outcome === 'taken') {
          return { ok: true, deliveredTo: 'lead' }
        }
        if (outcome === 'refused') {
          setCard(cardOf(id, false))
          return { ok: false, reason: 'no-chat', intakeStatus: 'rejected' }
        }
      }
      return {
        ok: false,
        reason: 'no-chat',
        intakeStatus: 'pending',
        canCheck: true,
        waitingFor: 'lead'
      }
    }
    const closeIntake: Bell['closeIntake'] = async () => {
      setCard(null)
      setClosed(true)
    }
    Reflect.set(window.api, 'pulseBell', { ...bridge, sendToChat, closeIntake })
    setCard(cardOf(id, false))
    return () => {
      Reflect.set(window.api, 'pulseBell', bridge)
    }
  }, [outcome, sends])
  return (
    <div className="hqp-root relative h-[360px] bg-background p-4 text-foreground [transform:translateZ(0)]">
      {card ? (
        <HqPlusRouterCardView card={card} now={AT + 60_000} onTake={() => {}} />
      ) : closed ? (
        <p data-closed>nothing to check</p>
      ) : null}
      <Toaster
        closeButton
        toastOptions={{ className: 'font-sans text-sm', duration: Number.POSITIVE_INFINITY }}
      />
    </div>
  )
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = performance.now() + 8_000
  while (!check()) {
    if (performance.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

const toastOf = (type: string): Element | null =>
  document.querySelector(`[data-sonner-toast][data-type="${type}"]:not([data-removed="true"])`)

function delivery(outcome: Outcome) {
  const sends: Sends = { fresh: 0, checks: 0 }
  return defineFixture({
    width: 640,
    setup: () => {
      toast.dismiss()
      sends.fresh = 0
      sends.checks = 0
    },
    render: () => <Stage outcome={outcome} sends={sends} />,
    interact: async (frame) => {
      const send = '.hqr-acts [data-main="true"]'
      await waitFor(() => frame.querySelector(send) !== null, 'the card')
      frame.querySelector<HTMLButtonElement>(send)?.click()
      await waitFor(() => toastOf('loading') !== null, 'the delivering notice')
      await waitFor(() => sends.checks > 0, 'a delivery check')
      if (outcome === 'taken') {
        await waitFor(() => document.querySelector('[data-closed]') !== null, 'the card to close')
        await waitFor(() => toastOf('success') !== null, 'the sent notice')
      }
      if (outcome === 'refused') {
        await waitFor(() => toastOf('error') !== null, 'the refusal')
      } else if (toastOf('error')) {
        throw new Error('A delivery under way must not show an error')
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
      if (sends.fresh !== 1) {
        throw new Error(`Sent ${sends.fresh} times`)
      }
    }
  })
}

export const waiting = delivery('waiting')
export const taken = delivery('taken')
export const refused = delivery('refused')
