import { HQ_VOICE_MARK, hqIsAudioName } from '../../shared/hq-voice-message'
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

/** File names of a message and, when all it holds is voice, what Slack heard in it. A heard file leaves
 *  the names: from there on the message is its text. */
export function slackMessageVoice(message: Record<string, unknown>): {
  files: string[]
  voiceOnly: boolean
  transcript: string | null
  note: string | null
} {
  const files = (Array.isArray(message.files) ? message.files : []).map(asSlackRecord)
  const typed = (asString(message.text) ?? '').replace(/<@[^>]+>/g, '').trim()
  const voiceOnly = !typed && files.length > 0 && files.every(isAudio)
  const heard = voiceOnly ? files.flatMap((file) => transcriptOf(file) ?? []) : []
  return {
    files: files
      .filter((file) => !voiceOnly || !transcriptOf(file))
      .flatMap((file) => {
        const name = asString(file.name)
        // Why: Slack lets people rename a clip, and later steps know audio by its name.
        return isAudio(file) && !hqIsAudioName(name ?? '')
          ? [`${name ?? 'audio_message'}.m4a`]
          : (name ?? [])
      }),
    voiceOnly,
    note: voiceOnly ? files.map(transcriptionNote).join(', ') : null,
    transcript: heard.length ? heard.join('\n') : null
  }
}

export function slackVoiceText(transcript: string): string {
  return `${transcript}\n${HQ_VOICE_MARK}`
}
