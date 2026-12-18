import { createHmac } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, readdir, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { HqRoute, HqRouterChat } from '../../shared/hq-router'

const DAY = 86_400_000
export const HQ_ROUTER_RULES = 'room-work-v5'
type Candidate = Pick<HqRouterChat, 'sessionId'>
type Proposal = Pick<HqRoute, 'target' | 'how'>

export function routingToken(secret: string, id: string): string {
  return createHmac('sha256', secret).update(id).digest('hex').slice(0, 32)
}

function routeSnapshot(
  secret: string,
  key: string,
  at: number,
  eligible: readonly string[],
  shortlist: readonly string[],
  proposal: Proposal,
  selected: Proposal
) {
  const chat = (id: string) => (id === 'new' ? id : routingToken(secret, id))
  const ids = (chats: readonly string[]) => [...new Set(chats.map(chat))]
  return {
    rules: HQ_ROUTER_RULES,
    at,
    event: routingToken(secret, key),
    candidates: ids(eligible),
    shortlist: ids(shortlist),
    how: proposal.how,
    proposed: proposal.how === 'none' || proposal.how === 'fallback' ? null : chat(proposal.target),
    selected: chat(selected.target)
  }
}

export type RouteSnapshot = ReturnType<typeof routeSnapshot>

// Separate local files. Only this observer's own dated files expire, and only while enabled.
async function save(dir: string, secret: string, row: RouteSnapshot): Promise<void> {
  const folder = join(dir, 'router-observations')
  const day = Math.floor(row.at / DAY)
  const prefix = `${routingToken(secret, 'observer-file')}-`
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const file = await open(
    join(folder, `${prefix}${day}.jsonl`),
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
    0o600
  )
  try {
    const stat = await file.stat()
    if (stat.isFile() && stat.size < 8 * 1024 * 1024) {
      await file.appendFile(`${JSON.stringify(row)}\n`)
    }
  } finally {
    await file.close()
  }
  for (const name of await readdir(folder)) {
    const match = name.startsWith(prefix) && /^(\d+)\.jsonl$/.exec(name.slice(prefix.length))
    if (match && Number(match[1]) < day - 6) {
      await unlink(join(folder, name))
    }
  }
}

export function observeRouter(env: NodeJS.ProcessEnv = process.env) {
  const dir = env.ORCA_HQ_ROUTER_SHADOW_DIR
  const secret = env.ORCA_HQ_ROUTER_SHADOW_KEY
  if (!dir || !isAbsolute(dir) || !secret || secret.length < 32) {
    return undefined
  }
  let eligible: string[] = []
  let shortlist: string[] = []
  return {
    candidates: (chats: readonly Candidate[]) => {
      eligible = chats.map((c) => c.sessionId)
    },
    shortlist: (chats: readonly Candidate[]) => {
      shortlist = chats.map((c) => c.sessionId)
    },
    record: async (key: string, at: number, proposed: Proposal, selected: Proposal) => {
      try {
        const row = routeSnapshot(secret, key, at, eligible, shortlist, proposed, selected)
        await save(dir, secret, row)
      } catch {
        console.warn('[hq-router] Local observation unavailable')
      }
    }
  }
}
