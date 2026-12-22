// Custom build (approve-short-list): a command that changes agent settings, hooks or HQ autonomy.yaml.
import { QUIET_REDIRECT } from './outgoing-remote-read'

// Lead 22.12: agent settings, hooks and HQ autonomy.yaml — journaled until the owner decides on a card.
const SETTINGS = String.raw`(?:\.claude/|claude-profiles/[^\s'"]*/)(?:settings(?:\.local)?\.json|hooks/)|\bautonomy\.yaml`
const EDITS_SETTINGS = new RegExp(
  String.raw`(?:>>?\s*|\btee\s+(?:-a\s+)?|\bsed\s[^\n;|&]*-i[^\n;|&]*|\b(?:cp|mv|rm|ln)\s[^\n;|&]*)['"]?[^\s'";|&]*(?:${SETTINGS})|\.write_text\(|\bopen\([^)\n]*,\s*['"][wa]|json\.dump\(|writeFileSync\(`
)

export const SETTINGS_FILE = new RegExp(SETTINGS)
// A step that only shows a file: the settings it names are not what the next step writes.
const READING_STEP =
  /(^|[\n;|&])[ \t]*(?:grep|rg|cat|head|tail|ls|wc|diff|stat|sed[ \t]+-n)[ \t](?:"[^"\n]*"|'[^'\n]*'|[^\n;|&<>"'])*(?=$|[\n;|&])/g

export function editsAgentSettings(command: string): boolean {
  const steps = command.replace(QUIET_REDIRECT, ' ').replace(READING_STEP, '$1')
  return SETTINGS_FILE.test(steps) && EDITS_SETTINGS.test(steps)
}
