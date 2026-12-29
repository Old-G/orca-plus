// Shared by the hq-legacy-route tests: the mutable capture and the mocked modules that read it.
export const capture = {
  worktree: '',
  sent: null as null | 'accepted' | 'rejected',
  settlement: 'accepted' as
    | 'accepted'
    | 'withdrawn'
    | 'waiting'
    | 'returned'
    | 'missing'
    | 'changed'
    | 'pending'
    | 'rejected'
    | 'exception',
  drainedText: null as null | string,
  unreadable: false,
  receipt: null as null | {
    fingerprint: string
    sessionId: string
    method: string
    status: string
    callerKey: string
    operationId: string
    result: { kind: string; messageId: string }
  },
  folder: 'local',
  launched: [] as unknown[],
  launchFails: false,
  /** Holds the opening chat until it settles. */
  launchGate: null as null | Promise<void>,
  mode: 'auto',
  hostTabs: new Map<string, string>(),
  limited: [] as string[],
  committed: [] as string[],
  operations: [] as string[],
  sessions: [] as string[],
  refuse: false,
  closed: [] as string[],
  withdraw: 'deleted' as 'deleted' | 'dispatched' | 'dispatched-once' | 'fails',
  draftReturned: false,
  withdrawn: [] as string[],
  discarded: [] as string[],
  checkpoint: (_phase: string) => {}
}

export const backgroundChatMock = {
  launchHqBackgroundChat: async (_runtime: unknown, target: unknown, options: unknown) => {
    capture.launched.push({ target, options })
    capture.checkpoint('launch')
    await capture.launchGate
    if (capture.launchFails) {
      return { ok: false, error: 'offline' }
    }
    capture.hostTabs.set('new', 'tab')
    return { ok: true, worktreeId: capture.worktree, sessionId: 'new', tabId: 'tab' }
  },
  limitHqChatToAuto: async (session: string) => {
    capture.limited.push(session)
    capture.checkpoint('ready')
    return true
  }
}

export const unusedChatMock = {
  closeUnusedRouterChat: async (
    _runtime: unknown,
    _store: unknown,
    _worktree: string,
    id: string
  ) => {
    capture.discarded.push(id)
  }
}

export function registryMock() {
  const settledSend = async (session: string, messageId: string) => {
    if (capture.settlement === 'exception') {
      throw new Error('lost connection')
    }
    if (capture.settlement === 'missing') {
      return null
    }
    if (capture.settlement === 'pending' || capture.settlement === 'rejected') {
      // Like rejectedCardTransition: a rejected drained draft goes back to the queue under its own id.
      const returned = capture.draftReturned
        ? { queuedMessageId: messageId.replace(/:sent$/, '') }
        : {}
      const submission = {
        clientMessageId: messageId,
        dispatchState: capture.settlement,
        ...returned
      }
      return { value: { clientMessageId: messageId, submission } }
    }
    if (capture.settlement === 'accepted' || capture.settlement === 'changed') {
      const { incomingBody } = await import('./hq-incoming-receipt')
      return {
        value: {
          clientMessageId: messageId,
          submission: {
            clientMessageId: messageId,
            dispatchState: 'accepted',
            payloadFingerprint: incomingBody(
              session,
              capture.settlement === 'changed' ? 'edited' : capture.committed.at(-1)!
            )
          }
        }
      }
    }
    return {
      value: { clientMessageId: messageId, queued: { messageId, state: capture.settlement } }
    }
  }
  const host = {
    tabs: {
      isSessionTabVisible: () => true,
      getSessionTabId: (sessionId: string) => capture.hostTabs.get(sessionId) ?? null
    },
    deps: {
      journalDatabase: {
        readers: {
          point: async (request: {
            sessionId: string
            operation: { kind: string; clientMessageId: string; operation?: { messageId: string } }
          }) => {
            const draft =
              capture.receipt?.result.kind === 'queued-draft'
                ? capture.receipt.result.messageId
                : null
            // Like the queue drain: a dispatched draft is sent under a new id, saved as consumedAs.
            if (request.operation.kind === 'queue') {
              const messageId = request.operation.operation!.messageId
              const text = capture.drainedText ?? capture.committed.at(-1)
              const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
              const card =
                messageId === draft ? { messageId, consumedAs: `${draft}:sent`, body } : null
              return { kind: 'queue', result: { kind: 'get', card } }
            }
            const id = request.operation.clientMessageId
            if (request.operation.kind === 'submission-body') {
              if (capture.unreadable) {
                throw new Error('the journal cannot be read')
              }
              const text = capture.drainedText ?? capture.committed.at(-1)
              const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
              return { kind: 'submission-body', body: id === `${draft}:sent` ? body : null }
            }
            if (id === draft) {
              return { kind: 'submission', submission: undefined }
            }
            const settled = await settledSend(request.sessionId, id)
            const value = settled?.value
            return {
              kind: 'submission',
              submission: value && 'submission' in value ? value.submission : undefined
            }
          }
        }
      },
      store: {
        isSessionExplicitlyClosed: (session: string) => capture.closed.includes(session),
        getConversation: () => ({ currentFence: 1 }),
        readCommandReceipt: async (_scope: unknown, id: string) =>
          capture.receipt?.operationId === id
            ? { verdict: 'readable', receipt: capture.receipt }
            : { verdict: 'absent' },
        getRecord: (_session: string) => ({
          lease: { runtimeFence: 1 },
          location: {
            workspaceKind: capture.worktree.startsWith('folder:') ? 'folder' : 'git-worktree',
            workspaceId: capture.worktree,
            executionHostId: 'local',
            wslDistro: null
          },
          permissionMode: capture.mode
        })
      }
    },
    queued: {
      queuedMessageDelete: async (_caller: unknown, request: { messageId: string }) => {
        if (capture.withdraw === 'fails') {
          throw new Error('lost connection')
        }
        capture.withdrawn.push(request.messageId)
        const deleted =
          capture.withdraw === 'deleted' ||
          (capture.withdraw === 'dispatched-once' && capture.withdrawn.length > 1)
        return deleted
          ? { ok: true, value: { deleted: true, messageId: request.messageId } }
          : {
              ok: true,
              value: { deleted: false, messageId: request.messageId, disposition: 'dispatched' }
            }
      }
    },
    // Like the real wait: a closed chat's journal is unloaded, so the call throws before any promise.
    waitForSendSettlement: (session: string, messageId: string) => {
      if (capture.closed.includes(session)) {
        throw new Error('agent session not attached')
      }
      return settledSend(session, messageId)
    },
    journalReads: () => ({
      submissionBody: () => ({
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: capture.committed.at(-1) }]
      })
    }),
    send: async (
      caller: { callerKey: string },
      request: {
        envelope: { clientOperationId: string; sessionId: string; payloadFingerprint: string }
        beforeRun?: () => void
        admitting?: () => void
        body: { blocks: { text: string }[] }
      }
    ) => {
      if (capture.refuse && request.envelope.sessionId === 'new') {
        return { ok: false, error: { code: 'outcome-unknown', message: 'receipt unreadable' } }
      }
      capture.checkpoint('beforeRun')
      request.beforeRun?.()
      capture.checkpoint('admitting')
      request.admitting?.()
      capture.committed.push(request.body.blocks[0].text)
      capture.operations.push(request.envelope.clientOperationId)
      capture.sessions.push(request.envelope.sessionId)
      capture.receipt = {
        sessionId: request.envelope.sessionId,
        fingerprint: request.envelope.payloadFingerprint,
        method: 'agentSession.send',
        status: 'accepted',
        callerKey: caller.callerKey,
        operationId: request.envelope.clientOperationId,
        result: { kind: 'queued-draft', messageId: request.envelope.clientOperationId }
      }
      capture.checkpoint('committed')
      if (capture.sent) {
        const submission = { clientMessageId: 'op', dispatchState: capture.sent }
        return { ok: true, value: { clientMessageId: 'op', submission } }
      }
      return {
        ok: true,
        value: { clientMessageId: 'op', queued: { messageId: 'op', state: 'waiting' } }
      }
    }
  }
  return { getStructuredAgentSessionHost: () => host }
}
