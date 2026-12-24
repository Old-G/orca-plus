export type SendFile = { path: string; sha256: string; content: Buffer }

/** What leaves, exactly as the yes covered it: the sender never opens a path again. */
export type SendLetter = {
  id: string
  toolName: string
  toolInput: Record<string, unknown>
  cwd: string | null
  files: readonly SendFile[]
}

export type SendReceipt = { externalId: string; url: string | null }

/** Thrown only when nothing has left for certain. Any other failure means «unknown». */
export class NotSentError extends Error {}

type FakeMood = 'works' | 'refuses' | 'breaks before' | 'breaks after' | 'hangs'

/** The only sender there is: it keeps the letters in memory. A real one comes after the owner's word. */
export class FakeSender {
  readonly #letters: SendLetter[] = []
  mood: FakeMood = 'works'
  /** What the service answers; null = an id of its own and no link. */
  receipt: SendReceipt | null = null

  get letters(): readonly SendLetter[] {
    return this.#letters
  }

  /** Why so strict: neither a look-alike nor a child class with a real `send` may pass. */
  static is(sender: unknown): sender is FakeSender {
    return (
      typeof sender === 'object' &&
      sender !== null &&
      #letters in sender &&
      sender.send === FakeSender.prototype.send
    )
  }

  async send(letter: SendLetter): Promise<SendReceipt> {
    if (this.mood === 'refuses') {
      throw new NotSentError('the fake refused it')
    }
    if (this.mood === 'breaks before') {
      throw new Error('connection lost')
    }
    this.#letters.push(letter)
    if (this.mood === 'breaks after') {
      throw new Error('connection lost')
    }
    if (this.mood === 'hangs') {
      return new Promise(() => {})
    }
    return this.receipt ?? { externalId: `fake-${this.#letters.length}`, url: null }
  }
}
