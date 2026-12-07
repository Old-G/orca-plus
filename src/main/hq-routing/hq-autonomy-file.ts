// Custom build (hq-codex-fix-ship-all, Codex 07.12 r2): HQ autonomy.yaml read for a fixing chat's level. Only a
// missing file is «no file» (fallback levels); a file that is there but cannot be read is refused like one
// that does not match its format, so fixing chats ask first (level 0) instead of taking the fallback.
import { readFile } from 'node:fs/promises'
import { parseHqAutonomy, type HqAutonomyConfig } from '../../shared/hq-autonomy'

export async function readHqAutonomyConfig(
  path: string,
  read: (path: string) => Promise<string> = (file) => readFile(file, 'utf8')
): Promise<HqAutonomyConfig> {
  try {
    return parseHqAutonomy(await read(path))
  } catch (error) {
    const config = parseHqAutonomy(null)
    return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
      ? config
      : { ...config, codexFix: null }
  }
}
