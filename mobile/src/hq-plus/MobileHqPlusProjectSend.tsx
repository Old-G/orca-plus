// Custom build (hq-send-to-project): «→ project» on an incoming card — the message goes to the project's lead.
// Nothing of React Native here: it stands inside the shared card, which is drawn as a page.
import { useState } from 'react'
import { HqPlusCardButtons } from '../../../src/shared/hq-plus-views/HqPlusCardShell'
import type { HqPlusCardButton } from '../../../src/shared/hq-plus-views/HqPlusCardShell'
import type { HqPlusTranslate } from '../../../src/shared/hq-plus-card-words'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { readProjectSlugs, type HqpLeadState } from './hq-card-to-project-calls'
import type { HqpProjectSend } from './hqp-project-sends'
import type { HqpProjectPart } from './use-hqp-project-send'

const SHOWN = 3

/** `project`: named when they lead another one than was pressed. */
function leadsLine(
  leads: HqpLeadState['leads'],
  t: HqPlusTranslate,
  project?: string
): string | null {
  if (!leads?.length) {
    return null
  }
  const names = leads.map(({ name }) => name).join(', ')
  return project
    ? t(
        'projectSend.severalLeadsOf',
        'Open leads of {{project}}: {{names}}. «To work» opens the card on the Mac, where you pick one.',
        { project, names }
      )
    : t(
        'projectSend.severalLeads',
        'Open leads: {{names}}. «To work» opens the card on the Mac, where you pick one.',
        { names }
      )
}

/** What a press on the first project would do now. */
function hintOf(
  state: HqpLeadState | undefined,
  chatTitle: (sessionId: string) => string | null,
  t: HqPlusTranslate
): string | null {
  switch (state?.state) {
    case 'open': {
      const title = state.sessionId ? chatTitle(state.sessionId) : null
      return title
        ? t('projectSend.leadOpenNamed', 'Its lead is open: {{title}}', { title })
        : t('projectSend.leadOpen', 'Its lead is open')
    }
    case 'new':
      return t('projectSend.leadNew', 'Starts a new lead chat')
    case 'opening':
      return t('projectSend.leadOpening', 'Its lead is opening')
    case 'blocked':
      return leadsLine(state.leads, t) ?? state.error ?? null
    default:
      return null
  }
}

const onItsWay = (t: HqPlusTranslate): string =>
  t('projectSend.pending', 'This message is already on its way to a chat; no answer yet.')

function statusOf(
  send: HqpProjectSend,
  name: string,
  t: HqPlusTranslate
): { error?: string | null; notes: (string | null | undefined)[] } {
  const elsewhere = !!send.to && send.to.toLowerCase() !== send.slug.toLowerCase()
  switch (send.kind) {
    case 'sending':
      return { notes: [t('projectSend.sending', 'Sending to {{name}}…', { name })] }
    case 'checking':
      if (send.unnamed) {
        return { notes: [onItsWay(t), send.note] }
      }
      return {
        notes: [
          send.chat
            ? t('projectSend.opening', '{{name}} is opening. Checking that it got the message…', {
                name
              })
            : t('projectSend.checking', 'Checking whether {{name}} got the message…', { name }),
          send.note
        ]
      }
    case 'sent':
      return { notes: [t('projectSend.sent', 'Sent to {{name}}', { name })] }
    case 'partial':
      return { notes: [t('projectSend.partial', 'Sent to {{name}} in part', { name }), send.note] }
    case 'refused':
      return { error: send.error, notes: [leadsLine(send.leads, t, elsewhere ? name : undefined)] }
  }
}

export function MobileHqPlusProjectSend({
  part,
  client,
  t,
  busy,
  chatTitle,
  onOpenChat
}: {
  part: HqpProjectPart
  client: RpcClient | null
  t: HqPlusTranslate
  /** Another button of the card is on its way. */
  busy: boolean
  /** A chat's name, when the phone's list has it. */
  chatTitle: (sessionId: string) => string | null
  onOpenChat: (sessionId: string) => void
}) {
  const { projects, send, free, unasked, pending } = part
  const [others, setOthers] = useState<string[] | 'reading' | 'failed' | null>(null)
  const offered = projects.slice(0, SHOWN)
  const nameOf = (slug: string): string =>
    projects.find((project) => project.slug === slug)?.name ?? slug
  const button = (slug: string, main = false): HqPlusCardButton => ({
    id: `project-${slug}`,
    label: `→ ${nameOf(slug)}`,
    main,
    disabled: busy,
    onClick: () => {
      setOthers(null)
      part.press(slug)
    }
  })
  const readOthers = async (): Promise<void> => {
    if (!client || others === 'reading') {
      return
    }
    setOthers('reading')
    setOthers((await readProjectSlugs(client)) ?? 'failed')
  }
  const listed = Array.isArray(others)
    ? others.filter((slug) => offered.every((project) => project.slug !== slug))
    : null
  const [first] = offered
  const hint = first && free ? hintOf(part.stateOf(first.slug), chatTitle, t) : null
  const said = send ? statusOf(send, nameOf(send.to ?? send.slug), t) : null
  const chat = send && 'chat' in send ? send.chat : undefined
  const title = chat ? chatTitle(chat) : null
  const after: HqPlusCardButton[] = [
    ...(unasked
      ? [
          {
            id: 'project-check',
            label: t('projectSend.checkAgain', 'Check again'),
            disabled: busy,
            onClick: part.check
          }
        ]
      : []),
    ...(chat && title
      ? [
          {
            id: 'project-chat',
            label: t('projectSend.openChat', 'Open «{{title}}»', { title }),
            ghost: true,
            onClick: () => onOpenChat(chat)
          }
        ]
      : [])
  ]
  const notes = [
    ...(said?.notes ?? []),
    send?.notice,
    pending ? onItsWay(t) : null,
    others === 'failed'
      ? t('projectSend.listFailed', 'The list of projects could not be read. Try again.')
      : null
  ].filter((line): line is string => !!line)
  return (
    <>
      {free && first ? (
        <>
          <HqPlusCardButtons
            buttons={[
              ...offered.map(({ slug }, index) => button(slug, index === 0)),
              {
                id: 'project-other',
                label:
                  others === 'reading'
                    ? t('projectSend.reading', 'Loading…')
                    : t('projectSend.other', 'other…'),
                ghost: true,
                disabled: busy,
                pending: others === 'reading',
                onClick: () => (listed ? setOthers(null) : void readOthers())
              }
            ]}
          />
          {hint ? <p className="hqp-note">{hint}</p> : null}
          {listed ? <HqPlusCardButtons buttons={listed.map((slug) => button(slug))} /> : null}
        </>
      ) : null}
      {said?.error ? <p className="hqp-error">{said.error}</p> : null}
      {notes.map((line) => (
        <p key={line} className="hqp-note">
          {line}
        </p>
      ))}
      <HqPlusCardButtons buttons={after} />
    </>
  )
}
