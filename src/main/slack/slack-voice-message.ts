import { HQ_VOICE_MARK, hqIsAudioName } from '../../shared/hq-voice-message'
import { HQ_INTAKE_TEXT_MAX } from '../../shared/hq-slack-intake'
import { asSlackRecord } from './slack-request'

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

function transcriptOf(file: Record<string, unknown>): string | null {
  const transcription = asSlackRecord(file.transcription)
  const preview = asSlackRecord(transcription.preview)
  const text = transcription.status === 'complete' ? asString(preview.content) : null
  return text && preview.has_more === true ? `${text}…` : text
}

/** What Slack sent about the transcript, for the log: its status and field names, never the words. */
function transcriptionNote(file: Record<string, unknown>): string {
  if (!file.transcription) {
    return 'absent'
  }
  const transcription = asSlackRecord(file.transcription)
  const keys = (value: unknown): string => Object.keys(asSlackRecord(value)).sort().join(' ')
  const status = asString(transcription.status) ?? 'without a status'
  return `${status} (${keys(transcription)}; preview: ${keys(transcription.preview) || 'none'})`.slice(
    0,
    200
  )
}

/** File names of a message and, when all it holds is voice, what Slack heard in it as the message's
 *  text. A heard file leaves the names: from there on the message is its text. */
export function slackMessageVoice(message: Record<string, unknown>): {
  files: string[]
  voiceOnly: boolean
  spoken: string | null
  note: string | null
} {
  const files = (Array.isArray(message.files) ? message.files : []).map(asSlackRecord)
  const typed = (asString(message.text) ?? '').replace(/<@[^>]+>/g, '').trim()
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
  return {
    files: withVoice && attached ? [...names, 'attachment'] : names,
    voiceOnly,
    note: voiceOnly ? files.map(transcriptionNote).join(', ') : null,
    spoken: heard.length
      ? `${heard.join('\n').slice(0, HQ_INTAKE_TEXT_MAX - 20)}\n${HQ_VOICE_MARK}`
      : null
  }
}

/** A voice message Slack heard in full reads as a typed one; any other message is returned as it is. */
export function slackMessageAsHeard(message: Record<string, unknown>): Record<string, unknown> {
  const { spoken, files } = slackMessageVoice(message)
  return spoken && !files.length ? { ...message, text: spoken, files: [] } : message
}
