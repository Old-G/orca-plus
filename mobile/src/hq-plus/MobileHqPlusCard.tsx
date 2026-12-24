// Custom build (hq-plus-phone): one decision in HQ+'s phone feed — the agent's question, a person's
// answer, a held message with paired review, a wait on the owner, a new report or
// a request that came in. Open while it waits; once decided it folds to two lines and opens on a tap.
import { ReviewCard } from './MobileBoardReview'
import { MobileGoAheadReview } from './MobileGoAheadReview'
import { useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { HQ_JOB_UNDO } from '../../../src/shared/hq-journal'
import { hqPlusLook } from '../../../src/shared/hq-plus-kinds'
import { hqPlusLedgerOnly } from '../../../src/shared/hq-plus-ledger-cards'
import { MobileHqPlusLedgerButtons } from './MobileHqPlusLedgerButtons'
import type { HqPlusPhoneResult } from './hq-plus-phone-actions'
import {
  closeHqPlusPhoneWait,
  doneHqPlusPhoneConversation,
  markHqPlusPhoneDone,
  skipHqPlusPhoneOwner,
  replyOnHqPlusPhoneCard,
  runHqPlusPhoneBellAction
} from './hq-plus-phone-actions'
import { hqp, hqpStyles } from './hq-plus-phone-theme'
import { hqpCardDraft } from './hq-plus-phone-column'
import { useHeldReply } from './hqp-card-settling'
import { useHqpCardPress } from './use-hqp-card-press'
import {
  HQP_OPEN_CHAT_ACTIONS,
  hqpChoices,
  hqpDoneLabel,
  hqpInboxActions,
  hqpNoteOf,
  hqpQuestionOf,
  hqpReportPath,
  hqpSourceLink
} from './mobile-hq-plus-card-model'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import {
  HqpBadge,
  HqpButton,
  HqpButtons,
  HqpCardFrame,
  HqpHead,
  clock,
  hqpCardStyles as s
} from './mobile-hq-plus-parts'

export function MobileHqPlusCard({
  card,
  flash,
  ctx,
  bare = false
}: {
  card: HqPlusCard
  flash: boolean
  ctx: HqpFeedContext
  /** Custom build (hq-project-cards): under its line in a project's card, without the tile. */
  bare?: boolean
}) {
  const look = hqPlusLook(card)
  const [expanded, setExpanded] = useState(false)
  // Why open: a closed card leaves nothing behind, and its Undo must work at once.
  const hold = card.open ? ctx.settling?.of(card, ctx.client) : undefined
  const { text, type, clear } = useHeldReply(hold)
  const chat = ctx.chatOf(card.sessionId)
  const report = card.type === 'report' ? hqpReportPath(card) : null
  const source = hqpSourceLink(card)
  const note = hqpNoteOf(card, report?.folder ?? null)
  const client = ctx.client
  const draftId =
    card.open && card.type === 'approve' ? hqpCardDraft(card, ctx.outbox?.listed) : null

  const { busy, error, run } = useHqpCardPress(hold, () => {
    clear()
    setExpanded(false)
    ctx.onChanged()
  })

  const head = (
    <HqpHead>
      {look.badges.map((badge) => (
        <HqpBadge key={badge.label} badge={badge} />
      ))}
      {note ? <Text style={styles.note}>{note}</Text> : null}
      <Text style={s.project}>{card.job ?? card.project ?? 'HQ'}</Text>
      <Text style={s.time}>{clock(card.at)}</Text>
    </HqpHead>
  )
  const chatName = chat ? (
    <Text style={s.chatName} numberOfLines={1}>
      {chat.title}
    </Text>
  ) : null
  const frame = (children: React.ReactNode) => (
    <HqpCardFrame
      look={look.kind}
      approve={card.type === 'approve' && card.open}
      flash={flash}
      project={card.project}
      color={ctx.colorOf(card.project)}
      bare={bare}
    >
      {children}
    </HqpCardFrame>
  )

  if (!card.open && !expanded) {
    return frame(
      <Pressable accessibilityRole="button" onPress={() => setExpanded(true)} style={styles.fold}>
        {head}
        <Text style={s.text} numberOfLines={1}>
          {card.type === 'move' ? hqpQuestionOf(card) : card.title}
        </Text>
        {card.done ? <Text style={s.done}>✓ {hqpDoneLabel(card.done)}</Text> : null}
      </Pressable>
    )
  }

  const sourceLink = source ? (
    <View style={s.foot}>
      <View style={s.spacer} />
      <Pressable accessibilityRole="link" onPress={() => ctx.openLink(source.url)}>
        <Text style={hqpStyles.link}>{source.label}</Text>
      </Pressable>
    </View>
  ) : null
  const openChat = chat ? () => ctx.openChat(chat) : null
  const reply = (value: string): void =>
    run('reply', () =>
      client ? replyOnHqPlusPhoneCard(client, card, value, ctx.hqPath) : Promise.resolve(NO_MAC)
    )

  const shownError =
    error ??
    (card.type === 'approve' ? null : hold?.reason) ??
    (card.undelivered ? `Not delivered: ${card.undelivered}` : null)

  return frame(
    <>
      {head}
      {chatName}
      {card.type === 'approve' ? (
        draftId ? (
          <ReviewCard card={card} draftId={draftId} ctx={ctx} />
        ) : card.open && card.entry?.refKind === 'draft' && card.entry.refId ? (
          <MobileGoAheadReview key={card.id} card={card} draftId={card.entry.refId} ctx={ctx} />
        ) : (
          <>
            <Text style={hqpStyles.hint}>{card.title.replace(/^Approve:\s*/, '')}</Text>
            {card.body ? <Text style={s.said}>{card.body}</Text> : null}
          </>
        )
      ) : card.type === 'report' ? (
        <Text style={s.text} numberOfLines={4}>
          {card.body ?? card.title}
        </Text>
      ) : (
        <>
          <Text style={s.question}>{hqpQuestionOf(card)}</Text>
          {card.report?.found ? <Text style={s.text}>Found: {card.report.found}</Text> : null}
          {card.report?.done ? (
            <Text style={s.text}>
              {card.job ? 'Did' : 'Done'}: {card.report.done}
            </Text>
          ) : null}
          {card.report?.next ? <Text style={s.text}>Next: {card.report.next}</Text> : null}
          {card.report?.learned && card.report.ask ? (
            <Text style={s.text}>Learned: {card.report.learned}</Text>
          ) : null}
          {!card.report && card.body && card.body !== hqpQuestionOf(card) ? (
            <Text
              style={card.type === 'reply' ? s.said : s.text}
              numberOfLines={(card.inbox?.engine?.members.length ?? 0) > 1 ? undefined : 8}
            >
              {card.body}
            </Text>
          ) : null}
        </>
      )}
      {card.done ? <Text style={s.done}>✓ {hqpDoneLabel(card.done)}</Text> : null}
      {card.open ? (
        <Buttons card={card} ctx={ctx} busy={busy} run={run} reply={reply} openChat={openChat} />
      ) : null}
      {!card.open && !card.done && card.job && card.report?.learned ? (
        <HqpButtons>
          <HqpButton
            label="Undo"
            ghost
            disabled={busy !== null}
            onPress={() => reply(HQ_JOB_UNDO)}
          />
        </HqpButtons>
      ) : null}
      {card.open && card.type === 'move' && card.address ? (
        <View style={styles.replyRow}>
          <TextInput
            value={text}
            onChangeText={type}
            editable={busy === null}
            placeholder={card.job ? 'Tell a chat what to do…' : 'Answer this chat…'}
            placeholderTextColor={hqp.faint}
            accessibilityLabel={card.job ? 'Answer this job' : 'Answer this chat'}
            multiline
            style={styles.replyInput}
          />
          <HqpButton
            label={busy === 'reply' ? 'Sending…' : 'Send'}
            main
            disabled={busy !== null || !text.trim()}
            onPress={() => reply(text)}
          />
        </View>
      ) : null}
      {shownError ? <Text style={hqpStyles.error}>{shownError}</Text> : null}
      {sourceLink}
      {expanded ? (
        <Pressable accessibilityRole="button" onPress={() => setExpanded(false)}>
          <Text style={[hqpStyles.link, styles.collapse]}>Collapse</Text>
        </Pressable>
      ) : null}
    </>
  )
}

const NO_MAC: HqPlusPhoneResult = { ok: false, message: 'Not connected to the Mac.' }

function Buttons({
  card,
  ctx,
  busy,
  run,
  reply,
  openChat
}: {
  card: HqPlusCard
  ctx: HqpFeedContext
  busy: string | null
  run: (key: string, action: () => Promise<HqPlusPhoneResult>) => void
  reply: (value: string) => void
  openChat: (() => void) | null
}) {
  const client = ctx.client
  const withClient =
    (action: (rpc: NonNullable<typeof client>) => Promise<HqPlusPhoneResult>) =>
    (): Promise<HqPlusPhoneResult> =>
      client ? action(client) : Promise.resolve(NO_MAC)
  // Custom build (hq-ledger-sources): an MR or a mail thread no other card stands for.
  if (hqPlusLedgerOnly(card)) {
    return (
      <MobileHqPlusLedgerButtons
        card={card}
        busy={busy}
        openLink={ctx.openLink}
        onDone={() =>
          run(
            'done',
            withClient((rpc) => doneHqPlusPhoneConversation(rpc, card))
          )
        }
      />
    )
  }
  if (card.type === 'move') {
    return (
      <HqpButtons>
        {hqpChoices(card).map((choice, index) => (
          <HqpButton
            key={choice}
            label={choice}
            main={index === 0}
            disabled={busy !== null || !card.address}
            onPress={() => reply(choice)}
          />
        ))}
        {openChat ? <HqpButton label="Open chat" onPress={openChat} /> : null}
        {card.inbox ? (
          <HqpButton
            label="Got it"
            ghost
            disabled={busy !== null}
            onPress={() =>
              run(
                'seen',
                withClient((rpc) => markHqPlusPhoneDone(rpc, card, 'seen'))
              )
            }
          />
        ) : card.entry?.status === 'open' ? (
          <HqpButton
            label="Skip"
            ghost
            disabled={busy !== null}
            onPress={() =>
              run(
                'skip',
                withClient((rpc) => skipHqPlusPhoneOwner(rpc, card))
              )
            }
          />
        ) : null}
      </HqpButtons>
    )
  }
  if (card.type === 'wait') {
    return (
      <HqpButtons>
        <HqpButton
          label="Done"
          main
          disabled={busy !== null}
          onPress={() =>
            run(
              'done',
              withClient((rpc) => closeHqPlusPhoneWait(rpc, card, 'resolved'))
            )
          }
        />
        <HqpButton
          label="Not needed"
          ghost
          disabled={busy !== null}
          onPress={() =>
            run(
              'drop',
              withClient((rpc) => closeHqPlusPhoneWait(rpc, card, 'cancelled'))
            )
          }
        />
      </HqpButtons>
    )
  }
  if (card.type === 'report') {
    const report = hqpReportPath(card)
    // Why: read on the phone, the report leaves «Waiting on you» there too, as Done does on the Mac.
    return (
      <HqpButtons>
        {report ? (
          <HqpButton label="Open report" main onPress={() => ctx.openReport(report.path)} />
        ) : null}
        <HqpButton
          label="Done"
          main={!report}
          ghost={report !== null}
          disabled={busy !== null || !card.inbox}
          onPress={() =>
            run(
              'seen',
              withClient((rpc) => markHqPlusPhoneDone(rpc, card, 'seen'))
            )
          }
        />
      </HqpButtons>
    )
  }
  if (!card.inbox || card.type === 'approve') {
    return null
  }
  const look = hqPlusLook(card)
  const actions = hqpInboxActions(card, look)
  const hints = actions.flatMap((action) => (action.hint ? [action.hint] : []))
  return (
    <>
      <HqpButtons>
        {actions.map((action, index) => (
          <HqpButton
            key={action.id}
            label={busy === action.id ? 'Working…' : action.label}
            main={index === 0}
            ghost={action.ghost}
            disabled={busy !== null}
            onPress={() =>
              HQP_OPEN_CHAT_ACTIONS.has(action.id) && openChat
                ? openChat()
                : run(
                    action.id,
                    withClient((rpc) => runHqPlusPhoneBellAction(rpc, card, action.id))
                  )
            }
          />
        ))}
        {look.kind === 'inbox' ? (
          <HqpButton
            label="Done"
            ghost
            disabled={busy !== null}
            onPress={() =>
              run(
                'done',
                withClient((rpc) => markHqPlusPhoneDone(rpc, card, 'done'))
              )
            }
          />
        ) : null}
      </HqpButtons>
      {hints.length > 0 ? <Text style={hqpStyles.hint}>{hints[0]}</Text> : null}
    </>
  )
}

const styles = StyleSheet.create({
  note: { color: hqp.mute, fontSize: 12 },
  fold: { gap: 6 },
  replyRow: { gap: 8 },
  replyInput: {
    minHeight: 44,
    maxHeight: 140,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: hqp.line2,
    backgroundColor: hqp.bg,
    color: hqp.fg,
    fontSize: 14.5,
    paddingHorizontal: 12,
    paddingVertical: 10
  },
  collapse: { alignSelf: 'flex-end' }
})
