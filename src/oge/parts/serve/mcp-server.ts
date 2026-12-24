import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { OgeHostContext, OgeService } from '../../kernel/part'
import { chatOfKey, serverProof, serveSecret } from './chat-key'
import { replyTo } from './mcp-messages'
import { answerWork, openToRead } from './work-answer'

const MAX_BODY = 64 * 1024
const RETRY_MS = 30_000

/** Why this request gets no answer; null when it may go on. A web page fails on every one of the first three. */
function refusal(request: IncomingMessage, port: number): number | null {
  const { host, origin, 'content-type': type } = request.headers
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
    return 403 // a page whose name was pointed at 127.0.0.1
  }
  if (origin !== undefined || request.headers['sec-fetch-site'] !== undefined) {
    return 403 // only browsers send these
  }
  if (request.url !== '/mcp') {
    return 404
  }
  if (request.method !== 'POST') {
    return 405
  }
  return /^application\/json\b/i.test(type ?? '') ? null : 415
}

async function readBody(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY) {
      return null
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  home: string,
  port: number
): Promise<void> {
  const end = (status: number, body?: unknown): void => {
    response.writeHead(status, {
      'cache-control': 'no-store',
      ...(status >= 400 ? { connection: 'close' } : {}),
      ...(body ? { 'content-type': 'application/json' } : {})
    })
    response.end(body ? JSON.stringify(body) : undefined)
  }
  const refused = refusal(request, port)
  if (refused) {
    return end(refused)
  }
  const key = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1]
  const chat = key ? chatOfKey(serveSecret(home), key) : null
  if (!chat) {
    const nonce = request.headers['x-oge-nonce']
    if (typeof nonce === 'string') {
      response.setHeader('x-oge-proof', serverProof(serveSecret(home), nonce))
    }
    return end(401)
  }
  const body = await readBody(request)
  if (body === null) {
    return end(413)
  }
  let message: unknown
  try {
    message = JSON.parse(body)
  } catch {
    return end(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'not JSON' } })
  }
  const reply = replyTo(message, '1', (work, form) => {
    const db = openToRead(home)
    try {
      return answerWork(db, chat, work, form)
    } finally {
      db.close()
    }
  })
  return end(reply ? 200 : 202, reply ?? undefined)
}

export function createWorkServer(home: string, port: number): Server {
  const server = createServer({ requestTimeout: 10_000 }, (request, response) => {
    handle(request, response, home, port).catch((error: unknown) => {
      // The reason stays in OGE's log: it may name files.
      console.error(`oge serve: ${error instanceof Error ? error.message : String(error)}`)
      if (response.headersSent) {
        response.destroy()
      } else {
        response.writeHead(500, { connection: 'close' }).end()
      }
    })
  })
  server.maxConnections = 32
  return server
}

/** Listens on this Mac only. A taken port never stops OGE: `oge health` names it, and it is tried again. */
export function startServing({ home, port }: OgeHostContext): OgeService | null {
  if (!port) {
    return null
  }
  serveSecret(home)
  const server = createWorkServer(home, port)
  let retry: NodeJS.Timeout | undefined
  let said = ''
  const listen = (): void => {
    server.listen(port, '127.0.0.1')
  }
  server.on('error', (error) => {
    if (said !== error.message) {
      said = error.message
      console.error(`oge serve: ${error.message}`)
    }
    retry = setTimeout(listen, RETRY_MS).unref()
  })
  server.on('listening', () => (said = ''))
  listen()
  return {
    problem: () => (server.listening ? null : said || 'not listening yet'),
    stop: () => {
      clearTimeout(retry)
      server.close()
      server.closeAllConnections()
    }
  }
}
