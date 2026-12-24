export function clock(at: number | null): string {
  return at ? new Date(at).toTimeString().slice(0, 5) : ''
}
