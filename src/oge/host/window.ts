// The window contract: all that OGE may ask of the app where chats run. A new app is one new `ChatWindow`.

export type ChatStatus = 'working' | 'idle' | 'blocked' | 'exited'

export type WindowChat = {
  hostId: string
  /** What `launch` or `resume` was given: OGE finds a chat by it after a crash. */
  name: string
  cwd: string
  status: ChatStatus
  /** The question a `blocked` chat stands at: every new one gets a new id. Null = it stands at none. */
  promptId: string | null
  /** The agent's own id of the conversation; null until the window learns it. */
  sessionId: string | null
  lastActivityAt: number
  /** Work goes on behind an ended turn; null = the window cannot tell. */
  background: boolean | null
  contextTokens: number | null
}

export type ChatStart = {
  name: string
  cwd: string
  args: readonly string[]
  env: Readonly<Record<string, string>>
}

export type WindowAbility = 'interrupt' | 'answer' | 'focus' | 'machines' | 'context'

/** Every call settles within a minute. A rejected one means «not known», never «did not happen»: OGE looks at
 *  `list` before it acts again. */
export type ChatWindow = {
  /** Host ids mean something only inside the window of this name. */
  readonly name: string
  capabilities(): Promise<readonly WindowAbility[]>
  launch(start: ChatStart & { prompt: string; machine?: string }): Promise<{ hostId: string }>
  list(): Promise<readonly WindowChat[]>
  /** Resolves once the chat has the text; from then on `list` shows it working. */
  send(hostId: string, text: string): Promise<void>
  interrupt(hostId: string): Promise<void>
  /** Resolves once the chat no longer runs. `onlyIdle`: a chat in a turn is left alone → `busy`. */
  stop(hostId: string, options?: { onlyIdle?: boolean }): Promise<'stopped' | 'busy'>
  /** The same conversation again, idle, with all it remembers. */
  resume(sessionId: string, start: ChatStart): Promise<{ hostId: string }>
  wait(hostId: string, until: ChatStatus, timeoutMs: number): Promise<boolean>
  read(hostId: string, lines: number): Promise<string>
  /** Rejects, with nothing answered, unless the chat still stands at this very question. */
  answer(hostId: string, promptId: string, choice: string): Promise<void>
  /** Shows the chat to the person. */
  focus(hostId: string): Promise<void>
  machines(): Promise<readonly string[]>
}
