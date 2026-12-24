import type { ChatStart, ChatStatus, ChatWindow, WindowAbility, WindowChat } from './window'

type FakeChat = WindowChat & { said: string[]; screen: string }

/** A window with no app behind it. Commands that act are written to `calls`. */
export class FakeWindow implements ChatWindow {
  readonly calls: string[] = []
  readonly chats = new Map<string, FakeChat>()
  /** The next calls of this command fail; `late` = the app did it all the same. */
  readonly failing = new Map<keyof ChatWindow, { times: number; late?: boolean }>()
  /** Told to every new chat; false = an agent whose conversation cannot be found again. */
  tellsSession = true
  /** Why a private field: a look-alike object with a real `launch` does not pass. */
  #count = 0
  #prompts = 0

  constructor(
    readonly name = 'fake',
    private readonly now: () => number = Date.now,
    /** Conversations outlive the window: two windows of one Mac share them. */
    readonly sessions = new Map<string, string[]>()
  ) {}

  static is(window: unknown): window is FakeWindow {
    return typeof window === 'object' && window !== null && #count in window
  }

  private async act<T>(command: keyof ChatWindow, about: string, work: () => T): Promise<T> {
    this.calls.push(`${command} ${about}`)
    const failing = this.failing.get(command)
    if (!failing || failing.times <= 0) {
      return work()
    }
    failing.times--
    if (failing.late) {
      work()
    }
    throw new Error(`${command} failed`)
  }

  private chat(hostId: string): FakeChat {
    const chat = this.chats.get(hostId)
    if (!chat || chat.status === 'exited') {
      throw new Error(`no running chat ${hostId}`)
    }
    return chat
  }

  private open(start: ChatStart, sessionId: string | null, status: ChatStatus): FakeChat {
    const hostId = `${this.name}-${++this.#count}`
    const chat: FakeChat = {
      hostId,
      name: start.name,
      cwd: start.cwd,
      status,
      promptId: null,
      sessionId,
      lastActivityAt: this.now(),
      background: false,
      contextTokens: 0,
      said: (sessionId && this.sessions.get(sessionId)) || [],
      screen: ''
    }
    if (sessionId) {
      this.sessions.set(sessionId, chat.said)
    }
    this.chats.set(hostId, chat)
    return chat
  }

  /** The running chat of this name. */
  named(name: string): FakeChat {
    const chat = [...this.chats.values()].find(
      (one) => one.name === name && one.status !== 'exited'
    )
    if (!chat) {
      throw new Error(`no running chat named ${name}`)
    }
    return chat
  }

  /** What happens inside the app by itself. */
  turn(name: string, status: ChatStatus): FakeChat {
    const promptId = status === 'blocked' ? `prompt-${++this.#prompts}` : null
    return Object.assign(this.named(name), { status, promptId, lastActivityAt: this.now() })
  }

  async capabilities(): Promise<readonly WindowAbility[]> {
    return ['interrupt', 'answer', 'focus', 'context']
  }

  launch(start: ChatStart & { prompt: string }): Promise<{ hostId: string }> {
    return this.act('launch', start.name, () => {
      const session = this.tellsSession ? `session-${this.name}-${this.#count + 1}` : null
      const chat = this.open(start, session, 'working')
      chat.said.push(start.prompt)
      return { hostId: chat.hostId }
    })
  }

  async list(): Promise<readonly WindowChat[]> {
    const failing = this.failing.get('list')
    if (failing && failing.times-- > 0) {
      throw new Error('list failed')
    }
    return [...this.chats.values()].map((chat) => ({ ...chat }))
  }

  send(hostId: string, text: string): Promise<void> {
    return this.act('send', hostId, () => {
      const chat = this.chat(hostId)
      chat.said.push(text)
      Object.assign(chat, { status: 'working', lastActivityAt: this.now() })
    })
  }

  interrupt(hostId: string): Promise<void> {
    return this.act('interrupt', hostId, () => void (this.chat(hostId).status = 'idle'))
  }

  stop(hostId: string, options: { onlyIdle?: boolean } = {}): Promise<'stopped' | 'busy'> {
    return this.act('stop', hostId, () => {
      const chat = this.chat(hostId)
      if (options.onlyIdle && chat.status !== 'idle') {
        return 'busy'
      }
      chat.status = 'exited'
      return 'stopped'
    })
  }

  resume(sessionId: string, start: ChatStart): Promise<{ hostId: string }> {
    return this.act('resume', start.name, () => {
      if (!this.sessions.has(sessionId)) {
        throw new Error(`no conversation ${sessionId}`)
      }
      return { hostId: this.open(start, sessionId, 'idle').hostId }
    })
  }

  async wait(hostId: string, until: ChatStatus): Promise<boolean> {
    return this.chats.get(hostId)?.status === until
  }

  read(hostId: string): Promise<string> {
    return this.act('read', hostId, () => this.chat(hostId).screen)
  }

  answer(hostId: string, promptId: string, choice: string): Promise<void> {
    return this.act('answer', hostId, () => {
      const chat = this.chat(hostId)
      if (chat.promptId !== promptId) {
        throw new Error(`the chat no longer stands at ${promptId}`)
      }
      chat.said.push(`answer: ${choice}`)
      Object.assign(chat, { status: 'working', promptId: null, lastActivityAt: this.now() })
    })
  }

  focus(hostId: string): Promise<void> {
    return this.act('focus', hostId, () => void this.chat(hostId))
  }

  async machines(): Promise<readonly string[]> {
    return []
  }
}
