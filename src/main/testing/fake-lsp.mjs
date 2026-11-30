#!/usr/bin/env node
// A stand-in language server for tests. It reports indexing through $/progress, answers definition, references,
// hover and symbols from fixed data, and puts what the client configured (its workspace/configuration answer) in
// its hover, so tests can check it. With FAKE_LSP_LOG set, it appends each method it's asked to that file.
import { appendFileSync } from 'node:fs'

let buffer = Buffer.alloc(0)
let root = ''
let configured = null
let nextId = 1000
const waiting = new Map()

function send(message) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }))
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`)
  process.stdout.write(body)
}
function ask(method, params) {
  const id = nextId++
  return new Promise((resolve) => {
    waiting.set(id, resolve)
    send({ id, method, params })
  })
}
const range = (line, start, end) => ({ start: { line, character: start }, end: { line, character: end } })

async function handle(message) {
  if (message.id !== undefined && !message.method) return waiting.get(message.id)?.(message.result)
  if (process.env.FAKE_LSP_LOG && message.method) appendFileSync(process.env.FAKE_LSP_LOG, `${message.method}\n`)
  const reply = (result) => send({ id: message.id, result })
  switch (message.method) {
    case 'initialize':
      root = message.params.rootUri
      configured = message.params.initializationOptions
      return reply({ capabilities: { definitionProvider: true, referencesProvider: true, hoverProvider: true, documentSymbolProvider: true, workspaceSymbolProvider: true } })
    case 'initialized': {
      const fromClient = await ask('workspace/configuration', { items: [{ section: 'intelephense' }] })
      configured = { init: configured, workspace: fromClient?.[0] ?? null }
      await ask('window/workDoneProgress/create', { token: 'index' })
      send({ method: '$/progress', params: { token: 'index', value: { kind: 'begin', title: 'Indexing', percentage: 0 } } })
      send({ method: '$/progress', params: { token: 'index', value: { kind: 'report', percentage: 50 } } })
      setTimeout(() => send({ method: '$/progress', params: { token: 'index', value: { kind: 'end' } } }), 200)
      return
    }
    case 'textDocument/definition':
      // Links, as Intelephense sends when the client supports them: one in the worktree and one outside it.
      return reply([
        { targetUri: `${root}/app/Billing/Invoice.php`, targetRange: range(9, 4, 30), targetSelectionRange: range(11, 20, 25) },
        { targetUri: 'file:///opt/vendor/laravel/Log.php', targetRange: range(0, 0, 0), targetSelectionRange: range(21, 0, 3) }
      ])
    case 'textDocument/references':
      return reply([{ uri: `${root}/app/Http/InvoiceController.php`, range: range(39, 8, 13) }])
    case 'textDocument/hover':
      return reply({ contents: { kind: 'markdown', value: `config: ${JSON.stringify(configured)}` } })
    case 'textDocument/documentSymbol':
      return reply([{ name: 'Invoice', kind: 5, range: range(2, 0, 40), selectionRange: range(2, 6, 13), children: [{ name: 'total', kind: 6, detail: '(): int', range: range(10, 4, 20), selectionRange: range(11, 20, 25) }] }])
    case 'workspace/symbol':
      return reply([{ name: 'Invoice', kind: 5, containerName: 'App\\Billing', location: { uri: `${root}/app/Billing/Invoice.php`, range: range(2, 6, 13) } }])
    case 'shutdown':
      return reply(null)
    case 'exit':
      return process.exit(0)
    default:
      if (message.id !== undefined) reply(null)
  }
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  for (;;) {
    const end = buffer.indexOf('\r\n\r\n')
    if (end < 0) return
    const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, end).toString())?.[1])
    if (buffer.length < end + 4 + length) return
    const message = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString())
    buffer = buffer.subarray(end + 4 + length)
    void handle(message)
  }
})
