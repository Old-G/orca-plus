import { request } from 'node:http'
import type { OgeVerifyContext } from '../../kernel/part'
import type { OgeTx } from '../../store/oge-tx'
import { roomToken, serveSecret } from './room-token'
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

/** The rooms that have chats, so that each is asked about every work. */
const roomsOf = (tx: OgeTx): string[] => [
  ...new Set([
    EVERY_ROOM,
    ...tx
      .all('SELECT DISTINCT room FROM works_origin WHERE room IS NOT NULL ORDER BY room')
      .map((row) => String(row.room))
  ])
]

/** `SAME n/n`: every work, from every room, in both forms, asked of the command and of the running MCP. */
export async function verifyServe({ tx, home, port }: OgeVerifyContext): Promise<string[]> {
  if (!home || !port) {
    throw new Error('oge: no port in config.json, MCP is off')
  }
  const secret = serveSecret(home)
  const rooms = roomsOf(tx)
  const works = planWorks(tx, EVERY_ROOM)
  const db = openToRead(home)
  let same = 0
  let longest = 0
  const different: string[] = []
  const seen = new Map(rooms.map((room) => [room, 0]))
  const agree = async (work: string, room: string, form: AnswerForm): Promise<boolean> => {
    const auth = { authorization: `Bearer ${roomToken(secret, room)}` }
    // Why three tries: OGE may read something new between the two answers.
    for (let attempt = 0; attempt < 3; attempt++) {
      const own = answerWork(db, work, room, form)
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
      for (const room of rooms) {
        for (const form of ['context', 'note'] as const) {
          equal = (await agree(work, room, form)) && equal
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
  const auth = { authorization: `Bearer ${roomToken(secret, EVERY_ROOM)}` }
  const status = async (headers: Record<string, string>): Promise<number> =>
    (await post(port, headers, { jsonrpc: '2.0', id: 1, method: 'ping' })).status
  const mixed = rooms.map((room) => works.filter((work) => viewWork(tx, work, room)?.mixed).length)
  return [
    `SAME ${same}/${works.length}`,
    `ROOMS ${rooms.map((room, i) => `${room}=${seen.get(room)} mixed=${mixed[i]}`).join(' · ')}`,
    `NOTE longest=${longest}/${MAX_NOTE_TOKENS}`,
    `GUARD ok=${await status(auth)} no_key=${await status({})} origin=${await status({ ...auth, origin: 'https://example.com' })} host=${await status({ ...auth, host: `example.com:${port}` })}`,
    ...(different.length > 0 ? [`DIFFERENT ${different.join(' ')}`] : [])
  ]
}
