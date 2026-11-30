import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { frame, parseFrames, RpcConnection } from './jsonrpc'

describe('parseFrames', () => {
  it('reads whole messages, keeps a partial one, and handles several in one chunk', () => {
    const one = frame({ jsonrpc: '2.0', id: 1, result: 'é' })
    const two = frame({ jsonrpc: '2.0', method: 'note', params: {} })
    const all = Buffer.concat([one, two])
    const first = parseFrames(all.subarray(0, one.length + 10))
    expect(first.messages).toEqual([{ jsonrpc: '2.0', id: 1, result: 'é' }])
    const second = parseFrames(Buffer.concat([first.rest, all.subarray(one.length + 10)]))
    expect(second.messages).toEqual([{ jsonrpc: '2.0', method: 'note', params: {} }])
    expect(second.rest.length).toBe(0)
  })

  it('skips a header block with no length', () => {
    const { messages } = parseFrames(Buffer.concat([Buffer.from('X-Junk: 1\r\n\r\n'), frame({ jsonrpc: '2.0', id: 2, result: null })]))
    expect(messages).toEqual([{ jsonrpc: '2.0', id: 2, result: null }])
  })
})

describe('RpcConnection', () => {
  const pair = () => {
    const fromServer = new PassThrough()
    const toServer = new PassThrough()
    const written: unknown[] = []
    toServer.on('data', (chunk: Buffer) => written.push(...parseFrames(chunk).messages))
    return { fromServer, toServer, written }
  }

  it('matches answers to requests, passes notifications on, and answers the server', async () => {
    const { fromServer, toServer, written } = pair()
    const notes: string[] = []
    const connection = new RpcConnection(fromServer, toServer, (method) => (method === 'workspace/configuration' ? [{ ok: true }] : null))
    connection.onNotification((method) => notes.push(method))
    const answer = connection.request('textDocument/hover', {})
    fromServer.write(frame({ jsonrpc: '2.0', method: '$/progress', params: {} }))
    fromServer.write(frame({ jsonrpc: '2.0', id: 7, method: 'workspace/configuration', params: {} }))
    fromServer.write(frame({ jsonrpc: '2.0', id: 1, result: { contents: 'x' } }))
    expect(await answer).toEqual({ contents: 'x' })
    expect(notes).toEqual(['$/progress'])
    expect(written).toContainEqual({ jsonrpc: '2.0', id: 7, result: [{ ok: true }] })
  })

  it('rejects errors, cancels timed-out requests, and fails everything once the server stops', async () => {
    const { fromServer, toServer, written } = pair()
    const connection = new RpcConnection(fromServer, toServer)
    const failing = connection.request('x', {})
    fromServer.write(frame({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Unhandled method x' } }))
    await expect(failing).rejects.toThrow('Unhandled method x')
    await expect(connection.request('slow', {}, 20)).rejects.toThrow("didn't answer slow")
    expect(written).toContainEqual({ jsonrpc: '2.0', method: '$/cancelRequest', params: { id: 2 } })
    const waiting = connection.request('later', {})
    fromServer.emit('close')
    await expect(waiting).rejects.toThrow('The language server stopped')
    await expect(connection.request('after', {})).rejects.toThrow('The language server stopped')
  })
})
