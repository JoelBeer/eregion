import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { pickVoice, sayCode, speakable, speechChunks } from '@shared/speech'
import { qwenLanguage, type QwenVoiceStatus, type VoiceAudio } from '@shared/qwenVoice'
import { DEFAULT_VOICE, whisperDownload, whisperFiles, whisperModel, whisperPrecision, type GpuSupport, type VoiceSettings, type WhisperPrecision } from '@shared/voice'

const CACHE = 'transformers-cache'
const SAMPLE_RATE = 16_000

/** `loading` is a model already downloaded, being read from the cache into the worker. */
export type ModelState = 'checking' | 'missing' | 'downloading' | 'loading' | 'ready' | 'error'

interface Voice {
  settings: VoiceSettings
  setSettings(settings: VoiceSettings): void
  model: string
  modelState: ModelState
  /** 0 to 1 while downloading. */
  progress: number
  error: string | null
  /** How Whisper runs best here: on the graphics chip when there is one. Null while that's being checked. */
  precision: WhisperPrecision | null
  /** How the loaded (or loading) model runs: q8 when it was downloaded for the processor, or the graphics chip couldn't run it. */
  running: WhisperPrecision | null
  /** The graphics chip was tried and couldn't run Whisper. */
  gpuFailed: boolean
  /** The download for the precision that runs best here, as "about 170 MB". */
  downloadSize: string
  download(): void
  remove(): Promise<void>
  transcribe(audio: Float32Array): Promise<string>
  /** True when dictation can start: Whisper chosen and a model ready or loading (the words wait for it). */
  usable: boolean
  /** The system voices there are, all languages. */
  voices: SpeechSynthesisVoice[]
  /** The voice replies are read in: the one chosen, or the best there is for the language. */
  speechVoice: SpeechSynthesisVoice | null
  /** Reads a reply aloud after anything already being read, unless replies are muted (`evenMuted` for a sample you asked for). Markdown is fine: only its prose is spoken. */
  speak(text: string, evenMuted?: boolean): void
  /** Switches replies aloud off or back on (the sidebar's button), stopping one being read. */
  setMuted(muted: boolean): void
  stopSpeaking(): void
  /** When a reply was last stopped (Stop, Esc, or talking over it), so the rest of one still being written stays quiet. */
  stoppedAt(): number
  speaking: boolean
  /** The Qwen voice's install, or null while that's being checked. */
  qwen: QwenVoiceStatus | null
  /** Replies are read by the Qwen voice: chosen in Settings, and installed. */
  qwenReads: boolean
  /**
   * The voice plays through the app, where the microphone's echo cancelling can take it out, so talk mode can
   * listen while it speaks. System voices play outside the app, so the mic would hear them.
   */
  playsInApp: boolean
  /** Loads the Qwen voice's model ahead of a reply, so the first one doesn't wait for it. */
  warm(): void
  /**
   * Reads lines one after another, telling you as each starts to be heard (for a walkthrough's highlight) and once
   * the last has finished, even with replies muted (you asked for it). Code names are said as words. Stopping
   * (stopSpeaking) ends it without `onDone`.
   */
  speakLines(lines: { key: string; text: string }[], handlers: { onStart(key: string): void; onDone(): void }): void
}

const VoiceContext = createContext<Voice | null>(null)

/** Whether a model's files for a precision are in the app's cache already. */
async function cached(model: string, precision: WhisperPrecision): Promise<boolean> {
  try {
    const urls = (await (await caches.open(CACHE)).keys()).map((request) => request.url).filter((url) => url.includes(`/${model}/`))
    return whisperFiles(precision).every((file) => urls.some((url) => url.endsWith(`/${file}`)))
  } catch {
    return false
  }
}

async function gpuSupport(): Promise<GpuSupport> {
  try {
    const adapter = await (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu?.requestAdapter()
    if (!adapter) return 'none'
    return adapter.features.has('shader-f16') ? 'webgpu-f16' : 'webgpu'
  } catch {
    return 'none'
  }
}

/** Whisper settings, the model download, one transcription worker, and the voice replies are read in, for the whole window. */
export function VoiceProvider({ children }: { children: ReactNode }): ReactElement {
  const [settings, setSettingsState] = useState<VoiceSettings>(DEFAULT_VOICE)
  const [modelState, setModelState] = useState<ModelState>('checking')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [precision, setPrecision] = useState<WhisperPrecision | null>(null)
  const [running, setRunning] = useState<WhisperPrecision | null>(null)
  // What's being loaded from the cache, before it's running.
  const [loadingAs, setLoadingAs] = useState<WhisperPrecision | null>(null)
  const [gpuFailed, setGpuFailed] = useState(false)
  const worker = useRef<Worker | null>(null)
  const pending = useRef(new Map<number, { resolve: (text: string) => void; reject: (error: Error) => void }>())
  const nextId = useRef(1)
  const files = useRef(new Map<string, { loaded: number; total: number }>())
  const model = whisperModel(settings.size, settings.language)

  useEffect(() => {
    void window.eregion.getSetting('voice', DEFAULT_VOICE).then((stored) => setSettingsState({ ...DEFAULT_VOICE, ...stored }))
    void gpuSupport().then((gpu) => setPrecision(whisperPrecision(gpu)))
  }, [])

  const getWorker = useCallback((): Worker => {
    if (worker.current) return worker.current
    const created = new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module' })
    created.onmessage = (event: MessageEvent<{ type: string; id?: number; text?: string; message?: string; file?: string; loaded?: number; total?: number; precision?: WhisperPrecision; wanted?: WhisperPrecision }>) => {
      const message = event.data
      if (message.type === 'progress' && message.total) {
        files.current.set(message.file ?? '', { loaded: message.loaded ?? 0, total: message.total })
        const all = [...files.current.values()]
        setProgress(Math.min(1, all.reduce((sum, file) => sum + file.loaded, 0) / all.reduce((sum, file) => sum + file.total, 0)))
      }
      if (message.type === 'ready') {
        setModelState('ready')
        setProgress(1)
        setRunning(message.precision ?? null)
        setGpuFailed(message.wanted !== 'q8' && message.precision === 'q8')
      }
      if (message.type === 'text' && message.id) {
        pending.current.get(message.id)?.resolve(message.text ?? '')
        pending.current.delete(message.id)
      }
      if (message.type === 'error') {
        if (message.id && pending.current.has(message.id)) {
          pending.current.get(message.id)?.reject(new Error(message.message))
          pending.current.delete(message.id)
        } else {
          setModelState('error')
          setError(message.message ?? 'Whisper failed to load')
        }
      }
    }
    worker.current = created
    return created
  }, [])

  // A model already in the cache loads straight away; a missing one waits for Download. One downloaded for the
  // processor still loads when the graphics chip could run it quicker: Settings offers that download.
  useEffect(() => {
    if (settings.engine !== 'whisper' || !precision) return
    let cancelled = false
    setModelState('checking')
    setRunning(null)
    setLoadingAs(null)
    void (async () => {
      const best = await cached(model, precision)
      const fallback = !best && precision !== 'q8' && (await cached(model, 'q8'))
      if (cancelled) return
      if (best || fallback) {
        setModelState('loading')
        setLoadingAs(best ? precision : 'q8')
        getWorker().postMessage({ type: 'load', model, precision: best ? precision : 'q8' })
      } else setModelState('missing')
    })()
    return () => {
      cancelled = true
    }
  }, [model, precision, settings.engine, getWorker])

  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const [speaking, setSpeaking] = useState(false)
  // Held until each finishes: Chromium can drop an utterance's end event once nothing refers to it.
  const utterances = useRef(new Set<SpeechSynthesisUtterance>())
  useEffect(() => {
    const synth = window.speechSynthesis
    if (!synth) return
    const update = (): void => setVoices(synth.getVoices())
    update()
    synth.addEventListener('voiceschanged', update)
    return () => synth.removeEventListener('voiceschanged', update)
  }, [])
  const speechVoice = pickVoice(voices, settings.language, navigator.language, settings.speechVoice)

  const [qwen, setQwen] = useState<QwenVoiceStatus | null>(null)
  useEffect(() => {
    void window.eregion.getQwenVoice().then(setQwen)
    return window.eregion.onEvent((event) => {
      if (event.type === 'qwen-voice') setQwen(event.status)
    })
  }, [])
  const qwenReads = settings.speechEngine === 'qwen' && qwen?.state === 'installed' && Boolean(window.eregionVoice)

  // The Qwen voice's sentences: each is sent with an id, and its audio comes back in pieces that play one after
  // another. Sentences still to come are kept, to read in a system voice should the Qwen voice fail.
  const pendingQwen = useRef(new Map<number, string>())
  // A walkthrough's lines: what each sentence's id belongs to, told when its first sound plays; and the one to end on.
  const tracked = useRef(new Map<number, { key: string; started: boolean; onStart(key: string): void; last?: () => void }>())
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  // Ids carry on from the clock, so after the window reloads they're still above any the voice was told to drop.
  const lastQwenId = useRef(Date.now())
  const player = useRef<{ context: AudioContext; next: number; sources: Set<AudioBufferSourceNode> } | null>(null)
  const refreshSpeaking = useCallback((): void => {
    setSpeaking(utterances.current.size > 0 || pendingQwen.current.size > 0 || (player.current?.sources.size ?? 0) > 0)
  }, [])

  const speakSystem = useCallback(
    (chunk: string, events?: { start?: () => void; end?: () => void }): void => {
      const synth = window.speechSynthesis
      if (!synth) return
      const utterance = new SpeechSynthesisUtterance(chunk)
      if (speechVoice) {
        utterance.voice = speechVoice
        utterance.lang = speechVoice.lang
      }
      utterance.rate = settings.speechRate
      const done = (): void => {
        // Stopped (cancel ends it as an error): no longer one of ours, so it doesn't count as finishing.
        const ours = utterances.current.delete(utterance)
        refreshSpeaking()
        if (ours) events?.end?.()
      }
      if (events?.start) utterance.onstart = events.start
      utterance.onend = done
      utterance.onerror = done
      utterances.current.add(utterance)
      synth.speak(utterance)
      setSpeaking(true)
    },
    [speechVoice, settings.speechRate, refreshSpeaking]
  )
  const fallback = useRef(speakSystem)
  fallback.current = speakSystem

  useEffect(() => {
    const play = (audio: Extract<VoiceAudio, { pcm: Uint8Array }>): void => {
      player.current ??= { context: new AudioContext(), next: 0, sources: new Set() }
      const { context } = player.current
      const samples = new Int16Array(audio.pcm.slice().buffer)
      if (samples.length === 0) return
      const buffer = context.createBuffer(1, samples.length, audio.rate)
      const channel = buffer.getChannelData(0)
      for (let index = 0; index < samples.length; index++) channel[index] = samples[index] / 32768
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(context.destination)
      const at = Math.max(context.currentTime + 0.02, player.current.next)
      source.start(at)
      player.current.next = at + buffer.duration
      const line = tracked.current.get(audio.id)
      if (line && !line.started) {
        line.started = true
        timers.current.add(setTimeout(() => line.onStart(line.key), Math.max(0, (at - context.currentTime) * 1000)))
      }
      player.current.sources.add(source)
      source.onended = () => {
        player.current?.sources.delete(source)
        refreshSpeaking()
      }
    }
    return window.eregionVoice?.onAudio((audio) => {
      // A sentence that was stopped: anything still arriving for it isn't wanted.
      if (!pendingQwen.current.has(audio.id)) return
      if ('pcm' in audio) return play(audio)
      const text = pendingQwen.current.get(audio.id)
      pendingQwen.current.delete(audio.id)
      const line = tracked.current.get(audio.id)
      tracked.current.delete(audio.id)
      if ('error' in audio && text) fallback.current(text, line ? { start: line.started ? undefined : () => line.onStart(line.key), end: line.last } : undefined)
      else if (line?.last && player.current) {
        // The last line ends once its sound has played out.
        const { context, next } = player.current
        timers.current.add(setTimeout(line.last, Math.max(0, (next - context.currentTime) * 1000)))
      }
      refreshSpeaking()
    })
  }, [refreshSpeaking])

  const stopped = useRef(0)
  const stopSpeaking = useCallback((): void => {
    stopped.current = Date.now()
    tracked.current.clear()
    for (const timer of timers.current) clearTimeout(timer)
    timers.current.clear()
    utterances.current.clear()
    window.speechSynthesis?.cancel()
    if (pendingQwen.current.size > 0) void window.eregion.clearQwen(lastQwenId.current)
    pendingQwen.current.clear()
    if (player.current) {
      for (const source of player.current.sources) {
        source.onended = null
        source.stop()
      }
      player.current.sources.clear()
      player.current.next = 0
    }
    setSpeaking(false)
  }, [])
  useEffect(() => stopSpeaking, [stopSpeaking])

  const value: Voice = {
    settings,
    setSettings: (next) => {
      setSettingsState(next)
      void window.eregion.setSetting('voice', next)
    },
    model,
    modelState,
    progress,
    error,
    precision,
    running: running ?? loadingAs,
    gpuFailed,
    downloadSize: whisperDownload(settings.size, precision ?? 'q8'),
    download: () => {
      if (!precision) return
      setError(null)
      setProgress(0)
      files.current.clear()
      setModelState('downloading')
      getWorker().postMessage({ type: 'load', model, precision })
    },
    remove: async () => {
      const cache = await caches.open(CACHE)
      for (const request of await cache.keys()) if (request.url.includes(`/${model}/`)) await cache.delete(request)
      worker.current?.terminate()
      worker.current = null
      setRunning(null)
      setLoadingAs(null)
      setModelState('missing')
    },
    transcribe: (audio) =>
      new Promise((resolve, reject) => {
        const id = nextId.current++
        pending.current.set(id, { resolve, reject })
        getWorker().postMessage({ type: 'transcribe', id, audio, language: settings.language }, [audio.buffer])
      }),
    // While a quicker version downloads, the one already loaded keeps transcribing.
    usable: settings.engine === 'whisper' && (modelState === 'ready' || modelState === 'loading' || running !== null),
    voices,
    speechVoice,
    speak: (text, evenMuted = false) => {
      if (settings.speechMuted && !evenMuted) return
      for (const chunk of speechChunks(speakable(text))) {
        if (!qwenReads) {
          speakSystem(chunk)
          continue
        }
        const id = ++lastQwenId.current
        pendingQwen.current.set(id, chunk)
        setSpeaking(true)
        window.eregion.speakQwen(id, chunk, settings.qwenVoice, qwenLanguage(settings.language)).catch(() => {
          if (!pendingQwen.current.delete(id)) return
          speakSystem(chunk)
        })
      }
    },
    stopSpeaking,
    stoppedAt: () => stopped.current,
    setMuted: (muted) => {
      if (muted) stopSpeaking()
      const next = { ...settings, speechMuted: muted }
      setSettingsState(next)
      void window.eregion.setSetting('voice', next)
    },
    speaking,
    qwen,
    qwenReads,
    playsInApp: qwenReads,
    warm: () => {
      if (qwenReads) void window.eregion.warmQwenVoice().catch(() => undefined)
    },
    speakLines: (lines, handlers) => {
      const chunks = lines.flatMap((line) => speechChunks(speakable(sayCode(line.text))).map((text) => ({ key: line.key, text })))
      // Read even with replies muted in the sidebar: you pressed Play, so you asked to hear it.
      if (chunks.length === 0) {
        handlers.onDone()
        return
      }
      chunks.forEach((chunk, index) => {
        const last = index === chunks.length - 1 ? handlers.onDone : undefined
        const first = index === 0 || chunks[index - 1].key !== chunk.key
        const start = first ? () => handlers.onStart(chunk.key) : undefined
        if (!qwenReads) {
          speakSystem(chunk.text, { start, end: last })
          return
        }
        const id = ++lastQwenId.current
        pendingQwen.current.set(id, chunk.text)
        tracked.current.set(id, { key: chunk.key, started: !first, onStart: handlers.onStart, last })
        setSpeaking(true)
        window.eregion.speakQwen(id, chunk.text, settings.qwenVoice, qwenLanguage(settings.language)).catch(() => {
          if (!pendingQwen.current.delete(id)) return
          tracked.current.delete(id)
          speakSystem(chunk.text, { start, end: last })
        })
      })
    }
  }
  return <VoiceContext.Provider value={value}>{children}</VoiceContext.Provider>
}

export function useVoice(): Voice {
  const voice = useContext(VoiceContext)
  if (!voice) throw new Error('useVoice needs a VoiceProvider')
  return voice
}

export interface Recording {
  /** The input level now, 0 to 1, for a meter. */
  level(): number
  stop(): Promise<Float32Array>
}

/** Records the microphone at 16 kHz mono, the way Whisper wants it. */
export async function startRecording(deviceId: string | null): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), channelCount: 1, echoCancellation: true, noiseSuppression: true } })
  const audio = new AudioContext({ sampleRate: SAMPLE_RATE })
  const source = audio.createMediaStreamSource(stream)
  const analyser = audio.createAnalyser()
  analyser.fftSize = 512
  const recorder = audio.createScriptProcessor(4096, 1, 1)
  const chunks: Float32Array[] = []
  recorder.onaudioprocess = (event) => chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)))
  source.connect(analyser)
  source.connect(recorder)
  recorder.connect(audio.destination)
  const samples = new Float32Array(analyser.fftSize)
  return {
    level: () => {
      analyser.getFloatTimeDomainData(samples)
      let peak = 0
      for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
      return Math.min(1, peak * 2)
    },
    stop: async () => {
      recorder.disconnect()
      source.disconnect()
      stream.getTracks().forEach((track) => track.stop())
      await audio.close()
      const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
      const all = new Float32Array(length)
      let offset = 0
      for (const chunk of chunks) {
        all.set(chunk, offset)
        offset += chunk.length
      }
      return all
    }
  }
}

export interface Dictation {
  state: 'idle' | 'listening' | 'transcribing'
  /** When the current state began (ms since the epoch), for a timer. */
  since: number
  level: number
  error: string | null
  start(viaShortcut?: boolean): Promise<void>
  stop(): Promise<void>
}

/** Dictation for one composer: start, stop, and the words that came back. */
export function useDictation(onText: (text: string, viaShortcut: boolean) => void): Dictation {
  const voice = useVoice()
  const [state, setStateOnly] = useState<'idle' | 'listening' | 'transcribing'>('idle')
  const [since, setSince] = useState(0)
  const setState = (next: 'idle' | 'listening' | 'transcribing'): void => {
    setStateOnly(next)
    setSince(Date.now())
  }
  const [level, setLevel] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const recording = useRef<Recording | null>(null)
  const shortcut = useRef(false)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)

  const stop = async (): Promise<void> => {
    const current = recording.current
    if (!current) return
    recording.current = null
    if (timer.current) clearInterval(timer.current)
    setLevel(0)
    setState('transcribing')
    try {
      const audio = await current.stop()
      // Under a third of a second is a slip of the key, not speech.
      if (audio.length > SAMPLE_RATE / 3) {
        const text = await voice.transcribe(audio)
        if (text) onText(text, shortcut.current)
      }
    } catch (caught) {
      setError((caught as Error).message)
    } finally {
      setState('idle')
    }
  }

  const start = async (viaShortcut = false): Promise<void> => {
    if (recording.current || !voice.usable) return
    // Talking over a reply stops it, as it would in a conversation.
    voice.stopSpeaking()
    setError(null)
    shortcut.current = viaShortcut
    try {
      recording.current = await startRecording(voice.settings.microphoneId)
      setState('listening')
      timer.current = setInterval(() => setLevel(recording.current?.level() ?? 0), 80)
    } catch (caught) {
      setError(caught instanceof DOMException && caught.name === 'NotFoundError' ? 'No microphone found' : (caught as Error).message)
    }
  }

  return { state, since, level, error, start, stop }
}

function useSecondsSince(since: number, running: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(timer)
  }, [running, since])
  return Math.max(0, Math.floor((now - since) / 1000))
}

/**
 * What dictation is doing, in words, while it's doing it: listening (with a level meter and a timer),
 * then transcribing (with a spinner), so it never looks as if nothing happened. Nothing shows when idle.
 */
export function DictationStatus({ dictation, finishHint }: { dictation: Dictation; finishHint: string }): ReactElement | null {
  const voice = useVoice()
  const seconds = useSecondsSince(dictation.since, dictation.state !== 'idle')
  if (dictation.state === 'idle') return null
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return (
    <div className="er-dictation" role="status" aria-live="polite">
      {dictation.state === 'listening' ? (
        <>
          <span className="er-dictation-dot" aria-hidden />
          <strong>Listening</strong>
          <span className="mono">{clock}</span>
          <span className="er-dictation-meter" aria-hidden>
            <span style={{ width: `${Math.round(dictation.level * 100)}%` }} />
          </span>
          <span className="er-dictation-hint">{finishHint}</span>
        </>
      ) : (
        <>
          <span className="er-spinner" aria-hidden />
          <strong>{voice.modelState === 'loading' ? 'Loading the speech model, then transcribing' : 'Transcribing what you said'}</strong>
          <span className="mono">{seconds}s</span>
          <span className="er-dictation-hint">Whisper runs on this machine, so a long recording takes a little while.</span>
        </>
      )}
    </div>
  )
}
