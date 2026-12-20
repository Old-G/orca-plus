import { invalidateLegacyRoutes } from './hq-incoming-hold'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { IncomingMode } from '../../shared/hq-incoming-review'

type Settings = { hqPath?: string | null; hqIncomingReview?: IncomingMode }
type Memory = { armed: () => boolean; remember: (on: boolean) => void }

export function incomingPolicy(
  settings: () => Settings,
  folder = join(homedir(), '.config', 'orca-plus'),
  memory?: Memory
) {
  const file = join(folder, 'incoming-review.json')
  let warning: string | undefined
  function failed(): IncomingMode {
    warning = 'Не удалось проверить настройку. Входящие останутся на ручном согласовании.'
    return 'manual'
  }
  function read(): IncomingMode {
    try {
      const current = settings()
      const armed = memory?.armed() || current.hqIncomingReview === 'manual'
      let raw: string
      try {
        raw = readFileSync(file, 'utf8')
      } catch (error) {
        return !armed && (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'legacy' : failed()
      }
      const value: unknown = JSON.parse(raw)
      if (!value || typeof value !== 'object') {
        return failed()
      }
      const path = Reflect.get(value, 'hqPath')
      const selected = Reflect.get(value, 'mode')
      if (
        typeof path !== 'string' ||
        !path ||
        !current.hqPath ||
        (selected !== 'manual' && selected !== 'legacy')
      ) {
        return failed()
      }
      if (path !== current.hqPath) {
        return armed ? failed() : 'legacy'
      }
      if (selected === 'legacy' && armed) {
        return failed()
      }
      if (selected === 'manual') {
        memory?.remember(true)
      }
      return selected
    } catch {
      return failed()
    }
  }
  let mode = read()
  const set = (next: IncomingMode) => {
    const current = settings()
    if (!current.hqPath) {
      return false
    }
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const tmp = join(folder, `${randomUUID()}.tmp`)
    writeFileSync(tmp, JSON.stringify({ hqPath: current.hqPath, mode: next }), {
      mode: 0o600,
      flag: 'wx'
    })
    renameSync(tmp, file)
    invalidateLegacyRoutes()
    mode = 'manual'
    try {
      memory?.remember(next === 'manual')
    } catch {
      failed()
      return false
    }
    mode = next
    warning = undefined
    return true
  }
  return { mode: () => mode, warning: () => warning, set }
}
