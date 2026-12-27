/** The journal wraps the worker's first line in "Done:". */
export function reportUrgency(
  text: string
): 'NEEDS DECISION' | 'BLOCKED' | 'WAITING FOR LEAD' | null {
  const first = text.trimStart().split('\n', 1)[0]
  const status =
    /^(?:Done:\s*)?(?:[^\s\d]*\d\S*\s*(?:[:·-]\s*)?)?(NEEDS DECISION|BLOCKED|WAITING FOR LEAD)\b/i
      .exec(first)?.[1]
      ?.toUpperCase()
  return status === 'NEEDS DECISION' || status === 'BLOCKED' || status === 'WAITING FOR LEAD'
    ? status
    : null
}
