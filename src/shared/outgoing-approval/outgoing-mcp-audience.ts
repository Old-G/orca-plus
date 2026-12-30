// Custom build (GA2): whether a call names the people it reaches. A tool's name says little (`complete_file_upload`
// posts a file to a channel), so the fields of the call are read, at any depth.

// Filled in, each of these is somebody who gets it.
const PEOPLE_KEY =
  /^(?:channel_?ids?|conversation_?ids?|chat_?ids?|thread_?ts|user_?ids|users|attendees|invitees|recipients?)$/i
const FLAG_KEY = /^(?:is_?public|notify_?all)$/i
// Why by value: `channel: "organic"` is a report's filter and `to: "2026-12-01"` a date.
const CHANNEL_ADDRESS = /^(?:[#@]\S|[CDG][A-Z0-9]{8,}$|-?\d+$)/
const MAIL_KEY = /^(?:to|cc|bcc)$/i

const filled = (value: unknown): boolean =>
  Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined && value !== ''

function reaches(key: string, value: unknown): boolean {
  if (PEOPLE_KEY.test(key)) {
    return filled(value)
  }
  if (FLAG_KEY.test(key)) {
    return value === true
  }
  if (/^channel$/i.test(key)) {
    return CHANNEL_ADDRESS.test(String(value))
  }
  return MAIL_KEY.test(key) && (JSON.stringify(value) ?? '').includes('@')
}

export function namesAudience(input: unknown): boolean {
  return (
    !!input &&
    typeof input === 'object' &&
    Object.entries(input).some(([key, value]) => reaches(key, value) || namesAudience(value))
  )
}

// Seen by people, but no words sent to them; a delete has a class of its own.
const QUIET =
  /^(?:react|reaction|pin|unpin|star|mark|mute|join|leave|archive|unarchive|remove|delete)$/

export function isQuietAct(verbs: string[]): boolean {
  return verbs.some((token) => QUIET.test(token))
}
