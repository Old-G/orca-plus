// Custom build (headquarters): adapters receive decoded payloads only from an authenticated reader.
import * as z from 'zod'
export const providers = [
  'slack',
  'clickup',
  'gitlab',
  'gmail',
  'github',
  'jira',
  'telegram',
  'other'
] as const
export type Provider = (typeof providers)[number]
const id = z.union([z.string().trim().min(1).max(256), z.number().int().safe()]).transform(String)
const actor = z.object({ id })
const slackMessage = z.object({
  ts: z.string().regex(/^\d+\.\d+$/),
  thread_ts: id.optional(),
  user: id,
  bot_id: z.never().optional(),
  subtype: z.never().optional(),
  edited: z.object({ ts: id }).optional()
})
const slack = z.object({
  team_id: id,
  event_id: id,
  event: z
    .object({
      type: z.literal('message'),
      channel: z.string().regex(/^C[A-Z0-9]{6,}$/)
    })
    .passthrough()
})
const clickup = z.object({
  task_id: id,
  webhook_id: id,
  history_items: z
    .array(z.object({ id, user: actor, comment: z.object({ id }).optional(), date: id }))
    .max(500)
})
const gitlab = z.object({
  object_kind: z.literal('note'),
  project: actor,
  user: actor,
  object_attributes: z.object({
    id,
    updated_at: id
  }),
  merge_request: z.object({ iid: id }).optional(),
  issue: z.object({ iid: id }).optional()
})
const github = z.object({
  repository: actor,
  sender: actor,
  issue: z.object({ number: id }),
  comment: z.object({ id, updated_at: id, user: actor })
})
const jira = z.object({
  issue: z.object({ id, fields: z.object({ project: actor }) }),
  user: z.object({ accountId: id }),
  comment: z.object({ id, updated: id })
})
const telegramMessage = z.object({
  chat: actor,
  message_id: id,
  message_thread_id: id.optional(),
  from: z.object({ id, is_bot: z.literal(false) }),
  date: id,
  edit_date: id.optional()
})
const telegram = z.object({
  update_id: id,
  message: telegramMessage.optional(),
  edited_message: telegramMessage.optional()
})
const mail = z.object({ historyId: id, threadId: id, id, label: id })
const canonical = z.object({ place: id, thread: id, message: id, version: id, author: id })

export type IntakeConnection = {
  provider: Provider
  account: string
  tenant: string
  self: readonly string[]
}
export type IntakeEvent = {
  place: string
  thread: string
  message: string
  version: string
  author: string
  delivery: string
}

// Never persist source bodies, embedded credentials, or event-provided destinations.
export function parseIntake(
  connection: IntakeConnection,
  payload: unknown,
  deliveryId?: string
): IntakeEvent[] {
  const events: IntakeEvent[] = []
  function add(
    place: string,
    thread: string,
    message: string,
    version: string,
    author: string,
    delivery = deliveryId
  ) {
    if (!delivery || delivery.length > 512 || connection.self.includes(author)) {
      return
    }
    events.push({ place, thread, message, version, author, delivery })
  }
  switch (connection.provider) {
    case 'slack': {
      const input = slack.safeParse(payload).data
      if (!input || connection.tenant !== input.team_id) {
        break
      }
      const e = input.event
      const msg = slackMessage.safeParse(e.subtype === 'message_changed' ? e.message : e).data
      if (msg) {
        add(
          e.channel,
          msg.thread_ts ?? msg.ts,
          msg.ts,
          msg.edited?.ts ?? msg.ts,
          msg.user,
          input.event_id
        )
      }
      break
    }
    case 'clickup': {
      const input = clickup.safeParse(payload).data
      if (input) {
        for (const item of input.history_items) {
          add(
            input.task_id,
            input.task_id,
            item.comment?.id ?? item.id,
            item.id,
            item.user.id,
            JSON.stringify([input.webhook_id, item.id])
          )
        }
      }
      break
    }
    case 'gitlab': {
      const input = gitlab.safeParse(payload).data
      if (input && !!input.merge_request !== !!input.issue) {
        const thread = input.merge_request
          ? `mr:${input.merge_request.iid}`
          : `issue:${input.issue?.iid}`
        add(
          input.project.id,
          thread,
          input.object_attributes.id,
          input.object_attributes.updated_at,
          input.user.id
        )
      }
      break
    }
    case 'github': {
      const input = github.safeParse(payload).data
      if (input && !connection.self.includes(input.comment.user.id)) {
        add(
          input.repository.id,
          input.issue.number,
          input.comment.id,
          input.comment.updated_at,
          input.sender.id
        )
      }
      break
    }
    case 'jira': {
      const input = jira.safeParse(payload).data
      if (input) {
        add(
          input.issue.fields.project.id,
          input.issue.id,
          input.comment.id,
          input.comment.updated,
          input.user.accountId
        )
      }
      break
    }
    case 'telegram': {
      const input = telegram.safeParse(payload).data
      const msg = input?.edited_message ?? input?.message
      if (msg && input) {
        add(
          msg.chat.id,
          msg.message_thread_id ?? msg.chat.id,
          msg.message_id,
          msg.edit_date ?? msg.date,
          msg.from.id,
          input.update_id
        )
      }
      break
    }
    case 'gmail': {
      // After the reader fetches authorized history, never the Pub/Sub wake-up itself.
      const input = mail.safeParse(payload).data
      if (input) {
        add(
          input.label,
          input.threadId,
          input.id,
          input.historyId,
          '',
          JSON.stringify([input.historyId, input.id])
        )
      }
      break
    }
    case 'other': {
      const input = canonical.safeParse(payload).data
      if (input) {
        add(input.place, input.thread, input.message, input.version, input.author)
      }
      break
    }
  }
  return events
}

export const slackWatchCommand = z
  .object({
    workId: z.string().uuid(),
    room: z.string().min(1).max(200),
    token: z.string().length(64),
    channel: z.string().regex(/^C[A-Z0-9]{6,}$/),
    thread: z.string().regex(/^\d{9,13}\.\d{6}$/),
    phone: z.boolean().optional(),
    action: z.enum(['watch', 'remove', 'react']),
    event: z.number().int().positive().optional()
  })
  .strict()
export type SlackWatchCommand = z.infer<typeof slackWatchCommand>

export const workSource = z.object({
  provider: z.enum(providers),
  place: z.string(),
  thread: z.string(),
  count: z.number(),
  phone: z.boolean().optional(),
  last: z.number().nullable(),
  lastMessage: z.string().nullable(),
  event: z.number().nullable(),
  reaction: z.enum(['pending', 'confirmed', 'uncertain']).nullable()
})
export type WorkSource = z.infer<typeof workSource>
