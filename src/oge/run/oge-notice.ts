import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

/** A notice on this Mac only: nothing leaves it. False when macOS did not take it. `OGE_NOTICE=off`: for trials. */
export async function showNotice(title: string, body: string): Promise<boolean> {
  if (process.platform !== 'darwin' || process.env.OGE_NOTICE === 'off') {
    return true
  }
  const script = [
    'on run argv',
    'display notification (item 1 of argv) with title (item 2 of argv)',
    'end run'
  ]
  try {
    await promisify(execFile)(
      '/usr/bin/osascript',
      [...script.flatMap((line) => ['-e', line]), body, title],
      { timeout: 5000 }
    )
    return true
  } catch (error) {
    console.error(`oge notice: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}
