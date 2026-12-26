import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { BaseSequencer } from 'vitest/node'
import base from './vitest.config.ts'
const order = readFileSync('config/ag1-order.txt', 'utf8').trim().split('\n')
class Order extends BaseSequencer {
  async sort(specs: any) {
    const k = (s: any) => { const i = order.indexOf(relative(process.cwd(), s.moduleId)); return i < 0 ? 1e6 : i }
    return specs.sort((a: any, b: any) => k(a) - k(b))
  }
  async shard(specs: any) { return specs }
}
export default (env: any) => {
  const c = (base as any)(env)
  c.test.sequence = { sequencer: Order }
  const p = c.test.projects.find((x: any) => x.test.name === 'bun-shared')
  p.test.include = order
  c.test.projects = [p]
  return c
}
