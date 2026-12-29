import { HQ_VOICE_MARK, hqIsAudioName } from '../../shared/hq-voice-message'
import { HQ_INTAKE_TEXT_MAX } from '../../shared/hq-slack-intake'
import { asSlackRecord } from './slack-request'
import { slackVoiceBook } from './slack-voice-book'

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function isAudio(file: Record<string, unknown>): boolean {
  const mime = asString(file.mimetype)
  return (
    file.subtype === 'slack_audio' ||
    (mime ? mime.startsWith('audio/') : hqIsAudioName(asString(file.name) ?? ''))
  )
}

const WORDS_MAX = HQ_INTAKE_TEXT_MAX - 20

/** What this Mac heard. Why before Slack's own words: those can come later, and a card must not change. */
function macWords(file: Record<string, unknown>): string | null {
  const id = asString(file.id)
  return (id && slackVoiceBook()?.textOf(id)) || null
}

function isCut(file: Record<string, unknown>): boolean {
  return (
    !macWords(file) && asSlackRecord(asSlackRecord(file.transcription).preview).has_more === true
  )
}

function transcriptOf(file: Record<string, unknown>): string | null {
  return macWords(file) ?? slackWords(file)
}

function slackWords(file: Record<string, unknown>): string | null {
  const transcription = asSlackRecord(file.transcription)
  const preview = asSlackRecord(transcription.preview)
  const text = transcription.status === 'complete' ? asString(preview.content) : null
  return text && isCut(file) ? `${text}…` : text
}

/** Slack held the file back and says nothing of its kind: it may be a picture as well as a voice. */
function isStub(file: Record<string, unknown>): boolean {
  return !!asString(file.file_access) && !asString(file.mimetype) && !asString(file.name)
}

/** For the log: is there a transcript, its status, and whether Slack held the file back. Never words
 *  or names. */
function transcriptionNote(file: Record<string, unknown>): string {
  const status = file.transcription
    ? (asString(asSlackRecord(file.transcription).status) ?? 'without a status')
    : 'absent'
  return `${status}, file_access ${asString(file.file_access) ?? 'absent'}`
}

/** What Slack writes for a tagged person, group or channel: a caption of these alone says nothing. */
const TAGS = /<(?:@|!(?:here|channel|everyone|subteam\^))[^>]*>/g

/** File names of a message and, when all it holds is voice, what Slack heard in it as the message's
 *  text. A heard file leaves the names: from there on the message is its text. */
export function slackMessageVoice(message: Record<string, unknown>): {
  files: string[]
  voiceOnly: boolean
  words: string | null
  spoken: string | null
  whole: boolean
  note: string | null
} {
  const files = (Array.isArray(message.files) ? message.files : []).map(asSlackRecord)
  const typed = (asString(message.text) ?? '').replace(TAGS, '').trim()
  const attached = Array.isArray(message.attachments) && message.attachments.length > 0
  const withVoice = files.some(isAudio)
  const voiceOnly = !typed && !attached && files.length > 0 && files.every(isAudio)
  const heard = voiceOnly ? files.flatMap((file) => transcriptOf(file) ?? []) : []
  const names = files
    .filter((file) => !voiceOnly || !transcriptOf(file))
    .flatMap((file) => {
      const name = asString(file.name)
      // Why: Slack lets people rename a clip, and later steps know audio by its name.
      if (isAudio(file) && !hqIsAudioName(name ?? '')) {
        return [`${name ?? 'audio_message'}.m4a`]
      }
      // Why a stand-in: beside a voice message, what we cannot name must still keep the card up.
      return name ?? (withVoice ? 'file' : [])
    })
  const words = heard.length ? heard.join('\n') : null
  return {
    files: withVoice && attached ? [...names, 'attachment'] : names,
    voiceOnly,
    note: voiceOnly || files.some(isStub) ? files.map(transcriptionNote).join('; ') : null,
    words,
    spoken: words && `${words.slice(0, WORDS_MAX)}\n${HQ_VOICE_MARK}`,
    whole: !!words && !names.length && words.length <= WORDS_MAX && !files.some(isCut)
  }
}

/** Has this Mac transcribe a voice message Slack did not. `soon`: its words are on their way.
 *  `keep`: the message itself is given back to the search once they come. */
export function askVoiceWords(
  message: Record<string, unknown>,
  channel: string,
  opts: { keep: boolean }
): 'soon' | 'waiting' | 'done' {
  const ts = asString(message.ts)
  const book = slackVoiceBook()
  if (!book || !ts || !slackMessageVoice(message).voiceOnly) {
    return 'done'
  }
  const files = (Array.isArray(message.files) ? message.files : []).map(asSlackRecord)
  return book.ask(
    { channel, ts, ...(opts.keep ? { match: message } : {}) },
    files.flatMap((file) => {
      const id = asString(file.id)
      const slackBusy = asSlackRecord(file.transcription).status === 'processing'
      return id ? [{ id, slackHeard: !!slackWords(file), slackBusy }] : []
    })
  )
}

/** A voice message heard in full reads as a typed one; any other message is returned as it is.
 *  Why in full: this is the check before a message goes out by itself, and the rest may say «don't». */
export function slackMessageAsHeard(message: Record<string, unknown>): Record<string, unknown> {
  const { spoken, whole } = slackMessageVoice(message)
  return whole ? { ...message, text: spoken, files: [] } : message
}
