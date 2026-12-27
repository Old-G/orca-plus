// Custom build (hq-plus-chat-verdict): the two lines a chat ends its turn with, for every rule that reads them.
// Why: \uXXXX keeps the orcad server bundle ASCII; the words are «Чат можно закрывать» and «не закрывай».
const CAN_CLOSE =
  '\u0427\u0430\u0442 \u043c\u043e\u0436\u043d\u043e \u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0442\u044c'
const KEEP_OPEN = '\u043d\u0435 \u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0439'

/** A whole line that says the chat can close; marks around it are allowed, other words are not. */
export const CAN_CLOSE_LINE = new RegExp(`^[^\\p{L}]*${CAN_CLOSE}[^\\p{L}]*$`, 'u')
export const CAN_CLOSE_START = new RegExp(`^${CAN_CLOSE}`, 'iu')
export const KEEP_OPEN_WORDS = new RegExp(KEEP_OPEN, 'iu')
/** The rest of the line is what the chat waits for. */
export const KEEP_OPEN_START = new RegExp(`^${KEEP_OPEN}\\s*:?\\s*(.*)$`, 'iu')
/** Also in English, for the chat's row; the auto-close reads only KEEP_OPEN_WORDS. */
export const KEEP_OPEN_ANY = new RegExp(
  `(?:${KEEP_OPEN.replace(' ', '\\s+')}|don['\u2019]?t\\s+close)`,
  'i'
)
