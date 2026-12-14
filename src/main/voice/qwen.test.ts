import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { QwenVoiceStatus, VoiceAudio } from '@shared/qwenVoice'
import { qwenLanguage, qwenVoiceLabel, QWEN_MODEL } from '@shared/qwenVoice'
import type { Runner } from '../runner'
import { parseSpeakLine, qwenPaths, QwenVoice } from './qwen'

/** A process that ends with `code` once started, or (for the speaking script) answers on its stdout. */
function fakeProcess(code: number | null, onInput?: (line: string, child: { stdout: PassThrough }) => void): ChildProcess {
  const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: PassThrough; kill: () => void }
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()
  child.kill = () => child.emit('close', null)
  if (code !== null) setTimeout(() => child.emit('close', code), 5)
  if (onInput) {
    let buffer = ''
    child.stdin.on('data', (chunk: Buffer) => {
      buffer += chunk.toString()
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) onInput(line, child)
    })
    setTimeout(() => child.stdout.write('loading weights\n{"ready": true, "rate": 24000, "voices": ["serena", "ryan"]}\n'), 5)
  }
  return child as unknown as ChildProcess
}

function fakeRunner(dir: string, options: { uv?: boolean; failAt?: string } = {}): { runner: Runner; calls: { argv: string[]; env?: Record<string, string> }[] } {
  const calls: { argv: string[]; env?: Record<string, string> }[] = []
  const runner = {
    runtime: { kind: 'native' },
    exec: async (argv: string[]) => (argv[0] === 'which' ? { code: options.uv === false ? 1 : 0, stdout: options.uv === false ? '' : '/usr/local/bin/uv\n', stderr: '' } : { code: 0, stdout: '', stderr: '' }),
    spawn: (argv: string[], spawnOptions?: { env?: Record<string, string> }) => {
      calls.push({ argv, env: spawnOptions?.env })
      if (options.failAt && argv.join(' ').includes(options.failAt)) {
        const child = fakeProcess(1)
        setTimeout(() => (child.stderr as PassThrough).write('No matching distribution found\n'), 1)
        return child
      }
      if (argv[1] === '-u') {
        return fakeProcess(null, (line, child) => {
          const message = JSON.parse(line) as { id: number; text: string }
          child.stdout.write(`{"id": ${message.id}, "pcm": "${Buffer.from([1, 0, 2, 0]).toString('base64')}"}\n{"id": ${message.id}, "done": true}\n`)
        })
      }
      // The model download: leaves a file the size check can see.
      if (argv.join(' ').includes('snapshot_download')) void mkdir(join(dir, 'hf'), { recursive: true }).then(() => writeFile(join(dir, 'hf', 'model.safetensors'), 'x'.repeat(1000)))
      return fakeProcess(0)
    }
  } as unknown as Runner
  return { runner, calls }
}

async function settle(voice: QwenVoice, statuses: QwenVoiceStatus[]): Promise<QwenVoiceStatus> {
  for (let tries = 0; tries < 200; tries++) {
    const last = statuses.at(-1)
    if (last && (last.state === 'installed' || last.state === 'failed')) return last
    await new Promise((wait) => setTimeout(wait, 10))
  }
  return voice.status()
}

describe('parseSpeakLine', () => {
  it('reads ready, audio, done and errors, and skips anything else the script prints', () => {
    expect(parseSpeakLine('{"ready": true, "rate": 24000, "voices": ["ryan"]}', 0)).toEqual({ type: 'ready', rate: 24000, voices: ['ryan'] })
    expect(parseSpeakLine(`{"id": 3, "pcm": "${Buffer.from([1, 2]).toString('base64')}"}`, 24000)).toEqual({ type: 'audio', audio: { id: 3, pcm: new Uint8Array([1, 2]), rate: 24000 } })
    expect(parseSpeakLine('{"id": 3, "done": true}', 24000)).toEqual({ type: 'audio', audio: { id: 3, done: true } })
    expect(parseSpeakLine('{"id": 3, "error": "Speaker not supported"}', 24000)).toEqual({ type: 'audio', audio: { id: 3, error: 'Speaker not supported' } })
    expect(parseSpeakLine('Fetching 12 files: 100%', 24000)).toBeNull()
  })
})

describe('Qwen voice helpers', () => {
  it("names the model's voices and languages", () => {
    expect(qwenVoiceLabel('ryan')).toBe('Ryan · English')
    expect(qwenVoiceLabel('new_voice')).toBe('new voice')
    expect(qwenLanguage('en')).toBe('english')
    expect(qwenLanguage('nl')).toBe('auto')
  })
})

describe('QwenVoice', () => {
  it('is only offered on Macs with Apple chips', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'eregion-qwen-'))
    const voice = new QwenVoice({ dir, runner: fakeRunner(dir).runner, onStatus: () => undefined, onAudio: () => undefined, platform: 'win32', arch: 'x64' })
    expect((await voice.status()).state).toBe('unsupported')
  })

  it("installs Python, mlx-audio and the model into its own folder, then says what it's taking", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'eregion-qwen-'))
    const { runner, calls } = fakeRunner(dir)
    const statuses: QwenVoiceStatus[] = []
    const voice = new QwenVoice({ dir, runner, onStatus: (status) => statuses.push(status), onAudio: () => undefined, platform: 'darwin', arch: 'arm64' })
    expect((await voice.status()).state).toBe('missing')
    voice.install()
    const done = await settle(voice, statuses)
    expect(done).toMatchObject({ state: 'installed', running: 'stopped' })
    const paths = qwenPaths(dir)
    expect(calls.map((call) => call.argv.slice(0, 3))).toEqual([
      ['/usr/local/bin/uv', 'venv', '--python'],
      ['/usr/local/bin/uv', 'pip', 'install'],
      [paths.python, '-c', expect.stringContaining('snapshot_download')]
    ])
    expect(calls[1].argv).toContain('mlx-audio==0.6.9')
    expect(calls[2].argv[2]).toContain(QWEN_MODEL)
    // Everything goes in the install's folder.
    expect(calls[0].env).toMatchObject({ HF_HOME: paths.hf, UV_PYTHON_INSTALL_DIR: paths.pythons, UV_CACHE_DIR: paths.cache, PYTHONNOUSERSITE: '1' })
    expect(statuses.filter((status) => status.state === 'installing').map((status) => status.state === 'installing' && status.step)).toEqual(expect.arrayContaining(['Getting Python ready', 'Installing mlx-audio', 'Downloading the voice model']))
    expect(JSON.parse(await readFile(paths.marker, 'utf8'))).toMatchObject({ mlxAudio: '0.6.9', model: QWEN_MODEL })
    expect(existsSync(paths.script)).toBe(true)
  })

  it('downloads uv when there is none on the PATH', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'eregion-qwen-'))
    const { runner, calls } = fakeRunner(dir, { uv: false })
    const statuses: QwenVoiceStatus[] = []
    const voice = new QwenVoice({ dir, runner, onStatus: (status) => statuses.push(status), onAudio: () => undefined, platform: 'darwin', arch: 'arm64' })
    voice.install()
    await settle(voice, statuses)
    expect(calls[0].argv.join(' ')).toContain('uv-aarch64-apple-darwin.tar.gz')
    expect(calls[1].argv[0]).toBe(qwenPaths(dir).uv)
  })

  it("says why an install failed, in the tool's own words", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'eregion-qwen-'))
    const statuses: QwenVoiceStatus[] = []
    const voice = new QwenVoice({ dir, runner: fakeRunner(dir, { failAt: 'mlx-audio' }).runner, onStatus: (status) => statuses.push(status), onAudio: () => undefined, platform: 'darwin', arch: 'arm64' })
    voice.install()
    expect(await settle(voice, statuses)).toEqual({ state: 'failed', error: "Couldn't install mlx-audio: No matching distribution found" })
  })

  it('loads the model when asked to speak, passes on the audio, and removes everything', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'eregion-qwen-'))
    const { runner, calls } = fakeRunner(dir)
    const statuses: QwenVoiceStatus[] = []
    const audio: VoiceAudio[] = []
    const voice = new QwenVoice({ dir, runner, onStatus: (status) => statuses.push(status), onAudio: (piece) => audio.push(piece), platform: 'darwin', arch: 'arm64' })
    voice.install()
    await settle(voice, statuses)
    await voice.speak(1, 'Hello.', 'ryan', 'english')
    await new Promise((wait) => setTimeout(wait, 30))
    expect(calls.at(-1)?.env).toMatchObject({ HF_HUB_OFFLINE: '1' })
    expect(statuses.at(-1)).toMatchObject({ state: 'installed', running: 'ready', voices: ['serena', 'ryan'] })
    expect(audio).toEqual([{ id: 1, pcm: new Uint8Array([1, 0, 2, 0]), rate: 24000 }, { id: 1, done: true }])
    await voice.remove()
    expect(existsSync(dir)).toBe(false)
    expect((await voice.status()).state).toBe('missing')
  })
})
