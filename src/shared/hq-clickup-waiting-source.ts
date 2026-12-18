export type ClickUpTaskRef = {
  kind: 'task' | 'comment'
  taskRef: string
  commentId: string | null
  parentId: string | null
  workspaceId: string | null
}
export type ClickUpChatRef = {
  kind: 'chat' | 'message'
  channelId: string
  messageId: string | null
  workspaceId: string | null
}
export type ClickUpWaitingRef = ClickUpTaskRef | ClickUpChatRef

const CHAT = /^clickup:chat:([a-zA-Z0-9_-]+)(?::([a-zA-Z0-9_-]+))?$/
const TASK = /^clickup:([a-zA-Z0-9-]+)(?::([a-zA-Z0-9]+))?$/
const CHAT_PATH = /^\/(\d+)\/(?:v\/cn|chat\/r)\/([a-zA-Z0-9_-]+)(?:\/t\/([a-zA-Z0-9_-]+))?\/?$/
const TASK_PATH = /^\/(?:(\d+)\/t|t(?:\/(\d+))?)\/([a-zA-Z0-9-]+)\/?$/

export function parseClickUpWaitingRef(input?: string | null): ClickUpWaitingRef | null {
  const ref = input?.trim()
  if (!ref || ref.length > 2048 || /[\s\\]/.test(ref)) {
    return null
  }
  const chat = CHAT.exec(ref)
  if (chat) {
    return {
      kind: chat[2] ? 'message' : 'chat',
      channelId: chat[1],
      messageId: chat[2] ?? null,
      workspaceId: null
    }
  }
  const task = TASK.exec(ref)
  if (task && task[1] !== 'chat') {
    return {
      kind: task[2] ? 'comment' : 'task',
      taskRef: task[1],
      commentId: task[2] ?? null,
      parentId: null,
      workspaceId: null
    }
  }
  if (!ref.startsWith('https://app.clickup.com/')) {
    return null
  }
  const url = new URL(ref)
  const channel = CHAT_PATH.exec(url.pathname)
  if (channel) {
    return {
      kind: channel[3] ? 'message' : 'chat',
      channelId: channel[2],
      messageId: channel[3] ?? null,
      workspaceId: channel[1]
    }
  }
  const path = TASK_PATH.exec(url.pathname)
  const comment = url.searchParams.get('comment')
  const reply = url.searchParams.get('threadedComment')
  if (
    !path ||
    (reply !== null && !comment) ||
    ['comment', 'threadedComment'].some((key) => {
      const ids = url.searchParams.getAll(key)
      return ids.length > 1 || ids.some((id) => !/^[a-zA-Z0-9]+$/.test(id))
    })
  ) {
    return null
  }
  return {
    kind: comment ? 'comment' : 'task',
    taskRef: path[3],
    commentId: reply ?? comment,
    parentId: reply ? comment : null,
    workspaceId: path[1] ?? path[2] ?? null
  }
}

export function clickUpQuestionRef(waiting: {
  sourceRef?: string | null
  source?: string | null
}): string | null {
  const ref = waiting.sourceRef?.trim() || waiting.source?.trim()
  return ref && /^(?:clickup(?::|$)|https:\/\/app\.clickup\.com\/)/.test(ref) ? ref : null
}

export function clickUpReadPlan(ref: ClickUpWaitingRef | null, recipient: string | null) {
  if (!ref) {
    return { scope: 'Saved source', reason: 'Unsupported ClickUp address' }
  }
  if ('channelId' in ref) {
    return {
      scope: ref.messageId ? 'Chat message and replies' : 'Direct messages',
      reason: recipient ? null : 'Link a ClickUp recipient to read this conversation'
    }
  }
  if (ref.commentId) {
    return {
      scope: recipient
        ? 'Comment thread and addressed task comments'
        : 'Comment thread and mentions only',
      reason: null
    }
  }
  return {
    scope: recipient ? 'Task comments from recipient' : 'Saved task link',
    reason: recipient ? null : 'No ClickUp recipient linked'
  }
}

export function clickUpWaitingUrl(
  ref: string | null | undefined,
  workspaceId: string | null
): string | null {
  const parsed = parseClickUpWaitingRef(ref)
  if (!parsed) {
    return null
  }
  const workspace =
    parsed.workspaceId ?? (workspaceId && /^\d+$/.test(workspaceId) ? workspaceId : null)
  const provided = ref?.trim().startsWith('https://') ? new URL(ref.trim()) : null
  if ('channelId' in parsed) {
    if (provided) {
      return provided.origin + provided.pathname
    }
    if (!workspace) {
      return null
    }
    const message = parsed.messageId ? `/t/${parsed.messageId}` : ''
    return `https://app.clickup.com/${workspace}/chat/r/${parsed.channelId}${message}`
  }
  if (parsed.taskRef.includes('-') && !workspace && !provided) {
    return null
  }
  const path = parsed.taskRef.includes('-') && workspace ? `${workspace}/` : ''
  const comment = parsed.commentId ? `?comment=${parsed.parentId ?? parsed.commentId}` : ''
  const reply = parsed.parentId ? `&threadedComment=${parsed.commentId}` : ''
  const task = provided
    ? provided.origin + provided.pathname
    : `https://app.clickup.com/t/${path}${parsed.taskRef}`
  return task + comment + reply
}
