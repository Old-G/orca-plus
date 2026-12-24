import type { OgeStore } from '../../store/oge-store'
import { FakeSender, NotSentError, type SendFile, type SendReceipt } from './fake-sender'
import { SendBook, type SendRecord, type SendState } from './send-book'
import { readSendFiles } from './send-files'
import { hashSend, judgeByOrcaRules, readAsk, type SendAsk, type SendJudge } from './send-request'

export type SendAnswer =
  /** A read: the chat goes on by itself. */
  | { state: 'pass' }
  /** Nothing was sent by this call. */
  | { state: 'stopped'; reason: string }
  /** `edited`: the words are the owner's, not the ones first asked for. */
  | { state: SendState; id: string; reason: string | null; edited: boolean }

export type OwnerAnswer = {
  outcome: 'approved' | 'rejected'
  by: string
  /** `hash` of the card the owner was looking at. */
  shown: string
  editedText?: string
}

const ACTOR = 'sending'
const SEND_TIMEOUT_MS = 60_000

const why = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const stopped = (reason: string): SendAnswer => ({
  state: 'stopped',
  reason: `Not sent: ${reason}`
})

/**
 * The one way out. `ask` and `status` are for chats; `cards`, `decide` and `settle` are the owner's and must
 * never be handed to a chat. Any failure before the send stops it; any doubt after it is «unknown».
 */
export class SendDoor {
  private readonly judge: SendJudge
  private readonly timeoutMs: number

  constructor(
    private readonly store: OgeStore,
    private readonly sender: FakeSender,
    options: { judge?: SendJudge; timeoutMs?: number } = {}
  ) {
    if (!FakeSender.is(sender)) {
      throw new Error('oge: this build sends only to a fake')
    }
    this.judge = options.judge ?? judgeByOrcaRules
    this.timeoutMs = options.timeoutMs ?? SEND_TIMEOUT_MS
    this.write((book) => {
      for (const id of book.idsIn('sending')) {
        book.move(id, ['sending'], 'unknown', { reason: 'OGE stopped in the middle of the send' })
      }
    })
  }

  private write<T>(work: (book: SendBook) => T): T {
    return this.store.transaction(ACTOR, (tx) => work(new SendBook(tx)))
  }

  private get book(): SendBook {
    return new SendBook(this.store.as(ACTOR))
  }

  async ask(ask: SendAsk): Promise<SendAnswer> {
    try {
      const { key, call } = readAsk(ask)
      const verdict = this.judge(call)
      if (!verdict) {
        return { state: 'pass' }
      }
      const files = readSendFiles(call, verdict.needsCard)
      const hash = hashSend(call, files)
      const id = this.write((book) => {
        const before = book.asked(key)
        if (before && (before.hash === hash || book.askedFor(key, hash))) {
          return before.id
        }
        if (before && ['sending', 'sent', 'unknown'].includes(before.state)) {
          throw new Error(`the earlier text of this request is already ${before.state}`)
        }
        const next =
          book.open(hash)?.id ?? book.add({ asker: ask.asker, call, verdict, files, hash })
        // Why the count: another chat may still wait for the earlier text.
        if (book.point(key, next, hash) === 0 && before) {
          book.move(before.id, ['card', 'approved'], 'replaced', { reason: 'the request changed' })
        }
        return next
      })
      return await this.deliver(id)
    } catch (error) {
      return stopped(why(error))
    }
  }

  status(asker: string, requestId: string): SendAnswer {
    try {
      const record = this.book.asked(JSON.stringify([asker, requestId]))
      return record ? this.answer(record.id) : stopped('no such request')
    } catch (error) {
      return stopped(why(error))
    }
  }

  cards(): SendRecord[] {
    const { book } = this
    return book.idsIn('card').flatMap((id) => book.get(id) ?? [])
  }

  async decide(id: string, answer: OwnerAnswer): Promise<SendAnswer> {
    try {
      this.write((book) => {
        const card = book.get(id)
        if (card?.state !== 'card' || !card.call) {
          throw new Error('this card is no longer open')
        }
        if (card.hash !== answer.shown) {
          throw new Error('the card changed after it was shown')
        }
        let { hash } = card
        if (answer.outcome === 'approved' && answer.editedText !== undefined) {
          if (!card.editField) {
            throw new Error('this card has no text to edit')
          }
          const toolInput = { ...card.call.toolInput, [card.editField]: answer.editedText }
          const call = { ...card.call, toolInput }
          hash = hashSend(call, card.files)
          book.edit(card, call, hash, answer.editedText)
        }
        const twin = answer.outcome === 'approved' ? book.leaving(hash) : null
        if (twin) {
          throw new Error(`the same content is already ${twin.state} as ${twin.id}`)
        }
        // Why spelled out: an outcome this build does not know must never read as a yes.
        book.move(id, ['card'], answer.outcome === 'approved' ? 'approved' : 'rejected')
        book.decided(id, answer.by)
      })
      return await this.deliver(id)
    } catch (error) {
      return stopped(why(error))
    }
  }

  /** The owner looked and says how an unknown send ended. It is never sent again by itself. */
  settle(id: string, outcome: 'sent' | 'failed', by: string): SendAnswer {
    try {
      this.write((book) => {
        if (!book.move(id, ['unknown'], outcome, { reason: `settled by ${by}` })) {
          throw new Error('this request is not unknown')
        }
      })
      return this.answer(id)
    } catch (error) {
      return stopped(why(error))
    }
  }

  /** After a restart: what has its yes and never started. */
  async deliverReady(): Promise<void> {
    for (const id of this.book.idsIn('approved')) {
      try {
        await this.deliver(id)
      } catch {
        // Stays approved and unsent; the next start tries again.
      }
    }
  }

  private answer(id: string): SendAnswer {
    const record = this.book.get(id)
    if (!record) {
      return stopped('no such request')
    }
    const { state, reason, hash, askedHash } = record
    return { state, id, reason, edited: hash !== askedHash }
  }

  private async deliver(id: string): Promise<SendAnswer> {
    const record = this.book.get(id)
    if (record?.state !== 'approved' || !record.call) {
      return this.answer(id)
    }
    const { call } = record
    let files: SendFile[]
    try {
      files = readSendFiles(call, record.needsCard)
    } catch (error) {
      this.write((book) => book.move(id, ['approved'], 'failed', { reason: why(error) }))
      return this.answer(id)
    }
    const hash = hashSend(call, files)
    if (hash !== record.hash) {
      return this.answer(this.askAgain(record, files, hash))
    }
    if (!this.claim(id)) {
      return this.answer(id)
    }
    // Why no await up to here: the send starts on the very bytes the hash was taken from.
    const { toolName, toolInput, cwd } = call
    const sending = (async () => this.sender.send({ id, toolName, toolInput, cwd, files }))()
    const finished = sending.then(
      (receipt) => this.finish(id, 'sent', { receipt }),
      (error: unknown) =>
        this.finish(id, error instanceof NotSentError ? 'failed' : 'unknown', {
          reason: why(error)
        })
    )
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        this.finish(id, 'unknown', { reason: 'no answer in time' })
        resolve()
      }, this.timeoutMs)
    })
    await Promise.race([finished, late])
    clearTimeout(timer)
    // Why no throw from here on: the caller would read it as «not sent».
    const lost: SendAnswer = {
      state: 'unknown',
      id,
      reason: 'the result could not be written down',
      edited: record.hash !== record.askedHash
    }
    try {
      const answer = this.answer(id)
      return answer.state === 'sending' ? lost : answer
    } catch {
      return lost
    }
  }

  /** What leaves is no longer what got the yes: that yes is spent, a new card opens. */
  private askAgain(record: SendRecord, files: readonly SendFile[], hash: string): string {
    return this.write((book) => {
      const call = record.call!
      const verdict = this.judge(call)
      if (!verdict) {
        throw new Error('the changed request is not readable')
      }
      if (
        !book.move(record.id, ['approved'], 'replaced', { reason: 'a file changed after the yes' })
      ) {
        return record.id
      }
      const next =
        book.open(hash)?.id ??
        book.add({
          asker: record.asker,
          call,
          verdict: { ...verdict, needsCard: true },
          files,
          hash
        })
      book.moveAsks(record.id, next, hash)
      return next
    })
  }

  /** Why a full sync: a power cut must not forget that this send had started. */
  private claim(id: string): boolean {
    const { db } = this.store
    db.exec('PRAGMA synchronous = FULL; PRAGMA fullfsync = ON')
    try {
      return this.write((book) => book.move(id, ['approved'], 'sending'))
    } finally {
      db.exec('PRAGMA synchronous = NORMAL; PRAGMA fullfsync = OFF')
    }
  }

  /** A receipt may still turn «unknown» into the truth; a failure to write leaves «sending» for the restart. */
  private finish(
    id: string,
    state: 'sent' | 'failed' | 'unknown',
    detail: { reason?: string; receipt?: SendReceipt }
  ): void {
    try {
      this.write((book) =>
        book.move(id, state === 'unknown' ? ['sending'] : ['sending', 'unknown'], state, detail)
      )
    } catch (error) {
      console.warn('oge: the result of a send was not written down:', why(error))
    }
  }
}
