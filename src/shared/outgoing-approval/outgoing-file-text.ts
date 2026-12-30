// Custom build (approve-short-list, owner 22.12): a message, a commit or a search quotes commands and runs none.

// A message to another chat, a commit or a merge request: its quoted words are read by people and agents.
// What grep looks for runs nowhere either: `grep "docker\|ssh "` is no pipe into ssh.
// Why no `$(` or backquote inside: this shell runs them. Why not `orca terminal`: a shell reads that text.
const TEXT_CALL = String.raw`(?:^|[\n;&|(])\s*(?:[\w./~-]{0,200}/)?(?:orca(?:-plus)?\s+(?:chat|agent|hq|pulse|worktree)|git\s+(?:-C\s+\S+\s+)?(?:commit|grep)|[efu]?grep|rg|gh\s+(?:pr|issue|release)|glab\s+(?:mr|issue|release))\s(?:[^\n;|&'"\x60$\\#]|(?<!\s)#|\\[\s\S]|\$(?!\()|'[^']*'|"(?:[^"\\$\x60]|\\[\s\S]|\$(?!\())*")*`
const QUOTED = String.raw`'[^']*'|"(?:[^"\\]|\\[\s\S])*"`
// Why quoted words come first: they are stepped over whole, so a commit inside `ssh h "…"` is no call here.
const TEXT_CALLS = new RegExp(String.raw`${QUOTED}|\\[\s\S]|(${TEXT_CALL})`, 'g')

export function withoutMessageText(command: string): string {
  return command.replace(TEXT_CALLS, (all, call: string | undefined) =>
    call ? call.replace(new RegExp(QUOTED, 'g'), '""') : all
  )
}
