import type { ChildProcess } from 'node:child_process'
import { readdir, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { MLX_AUDIO_VERSION, QWEN_MODEL, QWEN_MODEL_BYTES, type QwenVoiceStatus, type VoiceAudio } from '@shared/qwenVoice'
import type { Runner } from '../runner'

/**
 * Speaks one sentence at a time for the window: it reads requests as JSON lines and answers with the audio as it's
 * made, 16-bit samples in base64, so the first words play while the rest of the sentence is still being made.
 * `clear` drops every request up to an id (you stopped the reply).
 */
export const SPEAK_SCRIPT = String.raw`
import base64, json, queue, sys, threading
import numpy as np

def out(message):
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()

from mlx_audio.tts.utils import load_model

model = load_model(sys.argv[1])
voices = list(getattr(model, "supported_speakers", None) or [])
# The first sentence after loading is slow; it's spent here rather than on the first reply.
for _ in model.generate(text="Ready.", voice=voices[0] if voices else None, lang_code="english"):
    pass
out({"ready": True, "rate": model.sample_rate, "voices": voices})

jobs = queue.Queue()
cleared = [0]

def read():
    for line in sys.stdin:
        try:
            message = json.loads(line)
        except ValueError:
            continue
        if "clear" in message:
            cleared[0] = max(cleared[0], int(message["clear"]))
        else:
            jobs.put(message)
    jobs.put(None)

threading.Thread(target=read, daemon=True).start()

while True:
    job = jobs.get()
    if job is None:
        break
    id = int(job["id"])
    try:
        if id > cleared[0]:
            for result in model.generate(text=job["text"], voice=job["voice"], lang_code=job.get("language", "auto"), stream=True, streaming_interval=0.32):
                if id <= cleared[0]:
                    break
                samples = np.clip(np.array(result.audio, dtype=np.float32), -1.0, 1.0)
                out({"id": id, "pcm": base64.b64encode((samples * 32767).astype("<i2").tobytes()).decode("ascii")})
        out({"id": id, "done": True})
    except Exception as error:
        out({"id": id, "error": str(error)})
`

/** One line from the speaking script: ready with its voices, or a sentence's audio, end or error. */
export type SpeakLine = { type: 'ready'; rate: number; voices: string[] } | { type: 'audio'; audio: VoiceAudio }

/** Reads a line the speaking script wrote; anything else it prints (a library's warning) is null. */
export function parseSpeakLine(line: string, rate: number): SpeakLine | null {
  let message: Record<string, unknown>
  try {
    message = JSON.parse(line) as Record<string, unknown>
  } catch {
    return null
  }
  if (message.ready === true) return { type: 'ready', rate: Number(message.rate) || 24_000, voices: Array.isArray(message.voices) ? message.voices.map(String) : [] }
  const id = Number(message.id)
  if (!Number.isFinite(id)) return null
  if (typeof message.pcm === 'string') return { type: 'audio', audio: { id, pcm: new Uint8Array(Buffer.from(message.pcm, 'base64')), rate } }
  if (message.done === true) return { type: 'audio', audio: { id, done: true } }
  if (typeof message.error === 'string') return { type: 'audio', audio: { id, error: message.error } }
  return null
}

/** Where the install keeps everything, so Remove takes all of it. */
export function qwenPaths(dir: string): { venv: string; python: string; uv: string; pythons: string; cache: string; hf: string; script: string; marker: string } {
  return {
    venv: join(dir, 'venv'),
    python: join(dir, 'venv', 'bin', 'python'),
    uv: join(dir, 'uv', 'uv'),
    pythons: join(dir, 'pythons'),
    cache: join(dir, 'cache'),
    hf: join(dir, 'hf'),
    script: join(dir, 'speak.py'),
    marker: join(dir, 'installed.json')
  }
}

/** uv, which fetches a Python of the install's own and mlx-audio, when there isn't one on the PATH. */
const UV_VERSION = '0.13.10'
const UV_URL = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-aarch64-apple-darwin.tar.gz`

/** Stops the model after this long without speaking, giving back its memory (2 to 3 GB). */
const IDLE_MS = 15 * 60_000

async function folderBytes(path: string): Promise<number> {
  let total = 0
  let entries
  try {
    entries = await readdir(path, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    const full = join(path, entry.name)
    if (entry.isDirectory()) total += await folderBytes(full)
    else if (entry.isFile()) total += (await stat(full).catch(() => ({ size: 0 }))).size
  }
  return total
}

export interface QwenVoiceOptions {
  /** The install's folder, in the app's data folder. */
  dir: string
  runner: Runner
  /** The status changed: Settings shows it. */
  onStatus(status: QwenVoiceStatus): void
  /** A sentence's audio, for the window to play. */
  onAudio(audio: VoiceAudio): void
  platform?: NodeJS.Platform
  arch?: string
}

/** Installs, runs and removes the Qwen voice. One speaking process, started when there's something to say. */
export class QwenVoice {
  private current: QwenVoiceStatus = { state: 'missing' }
  private child: ChildProcess | null = null
  private ready: Promise<void> | null = null
  private rate = 24_000
  private voices: string[] = []
  private installing: ChildProcess | null = null
  private cancelled = false
  private idle: ReturnType<typeof setTimeout> | null = null
  private readonly paths: ReturnType<typeof qwenPaths>

  constructor(private readonly options: QwenVoiceOptions) {
    this.paths = qwenPaths(options.dir)
  }

  private set(status: QwenVoiceStatus): void {
    this.current = status
    this.options.onStatus(status)
  }

  private get supported(): string | null {
    const platform = this.options.platform ?? process.platform
    const arch = this.options.arch ?? process.arch
    return platform === 'darwin' && arch === 'arm64' ? null : 'The Qwen voice runs on Macs with Apple chips only.'
  }

  /** Python and mlx-audio, kept to the install's folder: nothing from your own Python setup leaks in. */
  private env(): Record<string, string> {
    return {
      HF_HOME: this.paths.hf,
      HF_HUB_DISABLE_TELEMETRY: '1',
      // Hugging Face's newer Xet downloads stalled part way in testing; plain HTTPS didn't.
      HF_HUB_DISABLE_XET: '1',
      UV_PYTHON_INSTALL_DIR: this.paths.pythons,
      UV_CACHE_DIR: this.paths.cache,
      PYTHONNOUSERSITE: '1',
      PYTHONPATH: '',
      VIRTUAL_ENV: ''
    }
  }

  async status(): Promise<QwenVoiceStatus> {
    const unsupported = this.supported
    if (unsupported) return { state: 'unsupported', reason: unsupported }
    if (this.current.state === 'installing' || this.current.state === 'failed') return this.current
    const marker = await readFile(this.paths.marker, 'utf8').catch(() => null)
    if (!marker) return (this.current = { state: 'missing' })
    const sizeMb = (JSON.parse(marker) as { sizeMb?: number }).sizeMb ?? null
    this.current = { state: 'installed', running: this.child ? (this.voices.length ? 'ready' : 'starting') : 'stopped', voices: this.voices, sizeMb }
    return this.current
  }

  /** Installs Python, mlx-audio and the model, reporting each step. Returns at once; the status says how it went. */
  install(): void {
    if (this.supported || this.current.state === 'installing') return
    this.cancelled = false
    void this.runInstall().catch((error: Error) => {
      if (this.cancelled) return
      this.set({ state: 'failed', error: error.message })
    })
  }

  private async step(argv: string[], step: string, failure: string): Promise<void> {
    this.set({ state: 'installing', step, progress: null })
    const child = this.options.runner.spawn(argv, { env: this.env() })
    this.installing = child
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString('utf8')).slice(-2000)))
    child.stdout?.on('data', () => undefined)
    const code = await new Promise<number>((resolve) => {
      child.on('error', () => resolve(127))
      child.on('close', (exit) => resolve(exit ?? 1))
    })
    this.installing = null
    if (this.cancelled) throw new Error('Cancelled')
    if (code !== 0) throw new Error(`${failure}${stderr.trim() ? `: ${stderr.trim().split('\n').slice(-3).join(' ')}` : ''}`)
  }

  private async uv(): Promise<string> {
    const found = await this.options.runner.exec(['which', 'uv'])
    if (found.code === 0 && found.stdout.trim()) return found.stdout.trim()
    await mkdir(join(this.options.dir, 'uv'), { recursive: true })
    await this.step(['bash', '-c', `curl -fsSL "${UV_URL}" | tar -xz -C "${join(this.options.dir, 'uv')}" --strip-components 1`], 'Downloading uv, the Python installer', "Couldn't download uv")
    return this.paths.uv
  }

  private async runInstall(): Promise<void> {
    await mkdir(this.options.dir, { recursive: true })
    const uv = await this.uv()
    await this.step([uv, 'venv', '--python', '3.12', this.paths.venv], 'Getting Python ready', "Couldn't set up Python")
    await this.step([uv, 'pip', 'install', '--python', this.paths.python, `mlx-audio==${MLX_AUDIO_VERSION}`], 'Installing mlx-audio', "Couldn't install mlx-audio")
    // The model, with a progress bar: the download's size against the model's.
    const watch = setInterval(() => {
      void folderBytes(this.paths.hf).then((bytes) => {
        if (this.current.state === 'installing' && this.current.step.startsWith('Downloading the voice')) this.set({ state: 'installing', step: this.current.step, progress: Math.min(0.99, bytes / QWEN_MODEL_BYTES) })
      })
    }, 1000)
    try {
      await this.step([this.paths.python, '-c', `from huggingface_hub import snapshot_download; snapshot_download(${JSON.stringify(QWEN_MODEL)})`], 'Downloading the voice model', "Couldn't download the voice model")
    } finally {
      clearInterval(watch)
    }
    await writeFile(this.paths.script, SPEAK_SCRIPT)
    // uv's download cache isn't needed once everything's installed.
    await rm(this.paths.cache, { recursive: true, force: true })
    const sizeMb = Math.round((await folderBytes(this.options.dir)) / 1e6)
    await writeFile(this.paths.marker, JSON.stringify({ mlxAudio: MLX_AUDIO_VERSION, model: QWEN_MODEL, sizeMb }))
    this.set({ state: 'installed', running: 'stopped', voices: [], sizeMb })
  }

  /** Stops the speaking process and deletes the install, or stops an install part way. */
  async remove(): Promise<void> {
    this.cancelled = true
    this.installing?.kill()
    this.stop()
    await rm(this.options.dir, { recursive: true, force: true })
    this.set(this.supported ? { state: 'unsupported', reason: this.supported } : { state: 'missing' })
  }

  /** Loads the model, if it isn't loaded already, so the first reply doesn't wait for it. */
  warm(): Promise<void> {
    if (this.ready) return this.ready
    const ready = this.launch()
    this.ready = ready
    ready.catch(() => {
      if (this.ready === ready) this.ready = null
    })
    this.keepAlive()
    return ready
  }

  private async launch(): Promise<void> {
    const status = await this.status()
    if (status.state !== 'installed') throw new Error('Install the Qwen voice in Settings › Voice first')
    this.set({ ...status, running: 'starting' })
    // The script is written again each start, so an app update's changes to it apply to an existing install.
    await writeFile(this.paths.script, SPEAK_SCRIPT)
    await new Promise<void>((resolve, reject) => {
      const child = this.options.runner.spawn([this.paths.python, '-u', this.paths.script, QWEN_MODEL], { env: { ...this.env(), HF_HUB_OFFLINE: '1' } })
      this.child = child
      // Writing to a process that has just quit would otherwise throw in the main process.
      child.stdin?.on('error', () => undefined)
      let buffer = ''
      let stderr = ''
      child.stdout?.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8')
        let index: number
        while ((index = buffer.indexOf('\n')) >= 0) {
          const parsed = parseSpeakLine(buffer.slice(0, index), this.rate)
          buffer = buffer.slice(index + 1)
          if (parsed?.type === 'ready') {
            this.rate = parsed.rate
            this.voices = parsed.voices
            if (this.current.state === 'installed') this.set({ ...this.current, running: 'ready', voices: parsed.voices })
            resolve()
          } else if (parsed?.type === 'audio') this.options.onAudio(parsed.audio)
        }
      })
      child.stderr?.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString('utf8')).slice(-2000)))
      child.on('error', (error) => reject(error))
      child.on('close', (code) => {
        if (this.child !== child) return
        this.child = null
        this.ready = null
        this.voices = []
        if (this.current.state === 'installed') this.set({ ...this.current, running: 'stopped', voices: [] })
        const last = stderr.trim().split('\n').at(-1)
        reject(new Error(`The Qwen voice stopped${last ? `: ${last}` : code ? ` (code ${code})` : ''}`))
      })
    })
  }

  private keepAlive(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = setTimeout(() => this.stop(), IDLE_MS)
  }

  /** Says a sentence; its audio comes back through onAudio under the same id. */
  async speak(id: number, text: string, voice: string, language: string): Promise<void> {
    await this.warm()
    this.keepAlive()
    this.child?.stdin?.write(`${JSON.stringify({ id, text, voice, language })}\n`)
  }

  /** Drops every sentence up to this id, including the one being said. */
  clear(id: number): void {
    this.child?.stdin?.write(`${JSON.stringify({ clear: id })}\n`)
  }

  stop(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = null
    const child = this.child
    this.child = null
    this.ready = null
    this.voices = []
    child?.stdin?.end()
    child?.kill()
    if (this.current.state === 'installed') this.set({ ...this.current, running: 'stopped', voices: [] })
  }
}
