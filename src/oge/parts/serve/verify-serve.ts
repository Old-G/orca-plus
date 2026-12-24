import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { OgeVerifyContext } from '../../kernel/part'
import type { OgeTx } from '../../store/oge-tx'
import { chatKey, serveSecret } from './chat-key'
import { createWorkServer } from './mcp-server'
import { answerWork, openToRead, type AnswerForm } from './work-answer'
import { planWorks } from './work-context'
import { MAX_NOTE_TOKENS, tokensAtMost } from './work-note'
import { EVERY_ROOM, viewWork } from './work-room'

const TOOL: Record<AnswerForm, string> = { context: 'work_get', note: 'work_note' }

type Reply = { status: number; body: string }

function post(port: number, headers: Record<string, string>, body: unknown): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const call = request(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        timeout: 30_000,
        headers: { 'content-type': 'application/json', ...headers }
      },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8')
          })
        )
        response.on('error', reject)
      }
    )
    call.on('timeout', () => call.destroy(new Error('no answer in 30 s')))
    call.on('error', reject)
    call.end(JSON.stringify(body))
  })
}

const call = (work: string, form: AnswerForm) => ({
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: TOOL[form], arguments: { work } }
})

/** One chat of each room, so that every room is asked about every work. */
const askersOf = (tx: OgeTx): { room: string; chat: string }[] =>
  tx
    .all(
      'SELECT room, MIN(chat) AS chat FROM works_origin WHERE room IS NOT NULL GROUP BY room ORDER BY room'
    )
    .map((row) => ({ room: String(row.room), chat: String(row.chat) }))

/**
 * `SAME n/n`: every work, from every room, in both forms, asked of the command and of MCP. The listener is its own,
 * on a free port, and is gone when the answer is there: the running OGE may well have its port off.
 */
export async function verifyServe({ tx, home }: OgeVerifyContext): Promise<string[]> {
  if (!home) {
    throw new Error('oge: no folder to read')
  }
  const server = createWorkServer(home)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', resolve)
  })
  try {
    return await compare(tx, home, (server.address() as AddressInfo).port)
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}

async function compare(tx: OgeTx, home: string, port: number): Promise<string[]> {
  const secret = serveSecret(home)
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' }
  const askers = askersOf(tx)
  if (askers.length === 0) {
    throw new Error('oge: no chat has a room on record, nobody to ask for')
  }
  const works = planWorks(tx, EVERY_ROOM)
  const db = openToRead(home)
  let same = 0
  let longest = 0
  const different: string[] = []
  const seen = new Map(askers.map(({ room }) => [room, 0]))
  const agree = async (
    work: string,
    { room, chat }: { room: string; chat: string },
    form: AnswerForm
  ): Promise<boolean> => {
    const auth = { authorization: `Bearer ${chatKey(secret, chat)}` }
    // Why three tries: OGE may read something new between the two answers.
    for (let attempt = 0; attempt < 3; attempt++) {
      const own = answerWork(db, chat, work, form)
      const reply = await post(port, auth, call(work, form))
      const { result } = JSON.parse(reply.body || '{}') as {
        result?: { isError: boolean; content: { text: string }[] }
      }
      if (result && result.isError === !own.found && result.content[0]?.text === own.text) {
        if (own.found && form === 'note') {
          longest = Math.max(longest, tokensAtMost(own.text))
          seen.set(room, seen.get(room)! + 1)
        }
        return true
      }
    }
    return false
  }
  try {
    for (const work of works) {
      let equal = true
      for (const asker of askers) {
        for (const form of ['context', 'note'] as const) {
          equal = (await agree(work, asker, form)) && equal
        }
      }
      if (equal) {
        same++
      } else {
        different.push(work)
      }
    }
  } finally {
    db.close()
  }
  const auth = { authorization: `Bearer ${chatKey(secret, askers[0]!.chat)}` }
  const status = async (headers: Record<string, string>): Promise<number> =>
    (await post(port, headers, ping)).status
  const mixed = (room: string): number =>
    works.filter((work) => viewWork(tx, work, room)?.mixed).length
  return [
    `SAME ${same}/${works.length}`,
    `ROOMS ${askers.map(({ room }) => `${room}=${seen.get(room)} mixed=${mixed(room)}`).join(' · ')}`,
    `NOTE longest=${longest}/${MAX_NOTE_TOKENS}`,
    `GUARD ok=${await status(auth)} no_key=${await status({})} origin=${await status({ ...auth, origin: 'https://example.com' })} host=${await status({ ...auth, host: `example.com:${port}` })}`,
    ...(different.length > 0 ? [`DIFFERENT ${different.join(' ')}`] : [])
  ]
}
