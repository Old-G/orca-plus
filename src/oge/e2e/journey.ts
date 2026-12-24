import { firstAddress } from '../parts/address/address-store'
import { findAddress } from '../parts/address/find-address'
import type { SendAnswer } from '../parts/sending/send-door'
import type { SendAsk } from '../parts/sending/send-request'
import { talkOfMessage } from '../parts/talks/talk-store'
import type { FakeWorld, Service } from './fake-world'

export const QUESTION = 'when does the report come?'
export const ANSWER = 'The report comes on Friday'
export const TASK = 'demo'

/** Why here and not in OGE: nothing there joins the parts yet. These steps are the owner, the chat and Orca+,
 *  and each may be done again from the start: after a crash nobody knows how far it got. */
export class Journey {
  message = ''
  private writtenAt = 0
  /** The chat asks anew only when it is told that nothing has left. */
  private asks = 1

  constructor(
    readonly world: FakeWorld,
    readonly service: Service = 'slack'
  ) {}

  get steps(): (() => Promise<void>)[] {
    return [
      () => this.workStarts(),
      () => this.messageComes(),
      () => this.ownerPassesItOn(),
      async () => void (await this.chatAnswers()),
      () => this.ownerSaysYes(),
      () => this.workCloses()
    ]
  }

  async run(from = 0, to = this.steps.length): Promise<void> {
    for (const step of this.steps.slice(from, to)) {
      await step()
    }
  }

  private async look(): Promise<void> {
    const { errors } = await this.world.look()
    if (Object.keys(errors).length > 0) {
      throw new Error(`the look failed: ${JSON.stringify(errors)}`)
    }
  }

  /** The conversation that carries the task, by its latest attempt. */
  get session(): string {
    const row = this.world.rows(
      'SELECT session_id FROM dispatch_attempt WHERE task = ? ORDER BY n DESC LIMIT 1',
      TASK
    )[0]
    return String(row?.session_id ?? '')
  }

  private get attempt(): { task: string; attempt: number } {
    const n = this.world.rows('SELECT MAX(n) AS n FROM dispatch_attempt WHERE task = ?', TASK)[0]?.n
    return { task: TASK, attempt: Number(n) }
  }

  /** The chat in the window ends its turn, if it has one. */
  private async turnEnds(): Promise<void> {
    const running = [...this.world.window.chats.values()].find((chat) => chat.status === 'working')
    if (running) {
      this.world.window.turn(running.name, 'idle')
    }
    await this.world.dispatcher.tick()
  }

  async workStarts(): Promise<void> {
    const { world } = this
    world.dispatcher.add({ id: TASK, work: 'W1', cwd: '/work/acme', brief: 'Lead the demo work' })
    await world.dispatcher.tick()
    await this.turnEnds()
    if (!world.rows("SELECT 1 FROM chat WHERE address = 'acme/lead-demo'").length) {
      world.orcaKnowsLead(this.session)
    }
    await this.look()
  }

  async messageComes(): Promise<void> {
    this.writtenAt ||= Date.now()
    this.message = this.world.annWrites(this.service, QUESTION, this.writtenAt)
    await this.look()
  }

  /** The owner sees the card with the chat OGE names and presses Yes. */
  async ownerPassesItOn(): Promise<void> {
    const { world, message } = this
    const { tx } = world
    if (this.service === 'slack' && !talkOfMessage(tx, message)?.shown) {
      throw new Error('Ann is on no card')
    }
    const address = firstAddress(tx, message) ?? findAddress(tx, message)
    const task = world.rows('SELECT task FROM dispatch_attempt WHERE session_id = ?', address.chat!)
    if (!task.length) {
      throw new Error(`no task behind ${address.chat}`)
    }
    world.dispatcher.tell(
      String(task[0]!.task),
      `pass:${message}`,
      String(tx.get('message', message)?.body)
    )
    world.cardDone()
    await this.look()
    await world.dispatcher.tick()
  }

  ask(text = ANSWER): SendAsk {
    const slack = this.service === 'slack'
    return {
      asker: this.session,
      requestId: `answer-${this.asks}`,
      toolName: slack ? 'mcp__slack__send_message' : 'mcp__clickup__clickup_create_task_comment',
      toolInput: slack
        ? { channel_id: 'C1', thread_ts: '1.1', text }
        : // Without a mention it is a note to nobody, and Orca+'s rules let that through.
          { task_id: 'DEV-1', comment_text: `[@Ann](#user_mention#1) ${text}` }
    }
  }

  async chatAnswers(): Promise<SendAnswer> {
    await this.turnEnds()
    let answer = await this.world.door.ask(this.ask())
    if (answer.state === 'failed') {
      this.asks++
      answer = await this.world.door.ask(this.ask())
    }
    return answer
  }

  /** Whoever is asked looks at Slack itself before saying how an unknown send ended. */
  async ownerSaysYes(): Promise<void> {
    const { door, sender } = this.world
    await door.deliverReady()
    let answer = door.status(this.session, `answer-${this.asks}`)
    if (answer.state === 'unknown') {
      const { id } = answer
      const left = sender.letters.some((letter) => letter.id === id)
      door.settle(id, left ? 'sent' : 'failed', 'owner')
      answer = await this.chatAnswers()
    }
    for (const card of door.cards()) {
      await door.decide(card.id, { outcome: 'approved', by: 'owner', shown: card.hash })
    }
  }

  async workCloses(): Promise<void> {
    const { world } = this
    await this.turnEnds()
    world.dispatcher.report(this.attempt, 'done', 'Ann has her answer')
    world.orcaClosesWork()
    await this.look()
  }
}
