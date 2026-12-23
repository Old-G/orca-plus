/** Said under a transcript. Why Slack's emoji form on its own line: the closing-words and question rules
 *  pass over it, so a spoken «thanks» is judged like a typed one. */
export const HQ_VOICE_MARK = ':voice_message:'

/** Slack gave only the start of the words: a greeting there does not mean nothing follows it. */
export function hqCutVoice(text: string): boolean {
  return text.endsWith(`\n${HQ_VOICE_MARK}`) && text.includes('…\n')
}

const AUDIO_NAME = /\.(?:m4a|mp3|aac|ogg|oga|opus|wav|flac|amr)$/i

export function hqIsAudioName(name: string): boolean {
  return AUDIO_NAME.test(name)
}

/** Only audio, no words and no transcript: there is nothing here a router could read. */
export function hqUnheardVoice(message: { text: string; files: readonly string[] }): boolean {
  return !message.text.trim() && message.files.length > 0 && message.files.every(hqIsAudioName)
}
