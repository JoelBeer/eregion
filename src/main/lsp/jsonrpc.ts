import type { Readable, Writable } from 'node:stream'

/** One JSON-RPC message as the Language Server Protocol frames it. */
export interface RpcMessage {
  jsonrpc: '2.0'
  id?: number | string | null
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

/**
 * Splits LSP framing (`Content-Length: n\r\n\r\n` then n bytes of JSON) into messages. Returns the whole messages
 * found and the bytes left over, which wait for the next chunk.
 */
export function parseFrames(buffer: Buffer): { messages: RpcMessage[]; rest: Buffer } {
  const messages: RpcMessage[] = []
  let rest: Buffer = buffer
  for (;;) {
    const end = rest.indexOf('\r\n\r\n')
    if (end < 0) break
    const length = Number(/Content-Length:\s*(\d+)/i.exec(rest.subarray(0, end).toString('ascii'))?.[1])
    if (!Number.isFinite(length)) {
      // A header block without a length can't be read; drop it and carry on from what follows.
      rest = rest.subarray(end + 4)
      continue
    }
    if (rest.length < end + 4 + length) break
    const body = rest.subarray(end + 4, end + 4 + length).toString('utf8')
    rest = rest.subarray(end + 4 + length)
    try {
      messages.push(JSON.parse(body) as RpcMessage)
    } catch {
      /* Not JSON: skipped. */
    }
  }
  return { messages, rest }
}

export function frame(message: RpcMessage): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body])
}

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number
  ) {
    super(message)
  }
}

interface Pending {
  resolve(value: unknown): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

/**
 * A JSON-RPC connection over a language server's stdio: requests with timeouts (a timed-out request is cancelled
 * with `$/cancelRequest`), notifications, and answers to the server's own requests.
 */
export class RpcConnection {
  private buffer: Buffer = Buffer.alloc(0)
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private closed: Error | null = null
  private notificationHandlers: ((method: string, params: unknown) => void)[] = []

  constructor(
    input: Readable,
    private readonly output: Writable,
    /** Answers the server's requests (workspace/configuration and the like). */
    private readonly onRequest: (method: string, params: unknown) => unknown = () => null
  ) {
    input.on('data', (chunk: Buffer) => this.receive(chunk))
    input.on('close', () => this.close(new Error('The language server stopped')))
    output.on('error', (error: Error) => this.close(error))
  }

  onNotification(handler: (method: string, params: unknown) => void): void {
    this.notificationHandlers.push(handler)
  }

  request<T>(method: string, params: unknown, timeoutMs = 30_000): Promise<T> {
    if (this.closed) return Promise.reject(this.closed)
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.notify('$/cancelRequest', { id })
        reject(new RpcError(`The language server didn't answer ${method} in ${Math.round(timeoutMs / 1000)} s`, -32800))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params: unknown): void {
    if (!this.closed) this.write({ jsonrpc: '2.0', method, params })
  }

  /** Fails every waiting request; later requests fail at once. */
  close(error: Error): void {
    if (this.closed) return
    this.closed = error
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
      this.pending.delete(id)
    }
  }

  get isClosed(): boolean {
    return this.closed !== null
  }

  private write(message: RpcMessage): void {
    try {
      this.output.write(frame(message))
    } catch (error) {
      this.close(error as Error)
    }
  }

  private receive(chunk: Buffer): void {
    const { messages, rest } = parseFrames(Buffer.concat([this.buffer, chunk]))
    this.buffer = rest
    for (const message of messages) {
      if (message.method && message.id !== undefined && message.id !== null) {
        // The server asks something of us.
        let result: unknown = null
        try {
          result = this.onRequest(message.method, message.params)
        } catch {
          result = null
        }
        this.write({ jsonrpc: '2.0', id: message.id, result: result ?? null })
      } else if (message.method) {
        for (const handler of this.notificationHandlers) handler(message.method, message.params)
      } else if (typeof message.id === 'number') {
        const pending = this.pending.get(message.id)
        if (!pending) continue
        this.pending.delete(message.id)
        clearTimeout(pending.timer)
        if (message.error) pending.reject(new RpcError(message.error.message, message.error.code))
        else pending.resolve(message.result)
      }
    }
  }
}
