import { useCallback, useEffect, useRef, useState } from 'react'
import { isNoise } from '@shared/speech'
import { TurnDetector } from '@shared/turns'
import { useVoice } from './voice'

const SAMPLE_RATE = 16_000
const FRAME = 512

/**
 * - `listening`: waiting for you to speak.
 * - `hearing`: you're talking.
 * - `transcribing`: Whisper is turning it into words.
 * - `paused`: a system voice is reading through the speakers, which the mic would hear, so it waits.
 */
export type TalkState = 'off' | 'starting' | 'listening' | 'hearing' | 'transcribing' | 'paused'

export interface Talk {
  state: TalkState
  /** The microphone's level, 0 to 1, for a meter. */
  level: number
  error: string | null
  /** True when talking over a reply stops it: the voice plays in the app, or you wear headphones. */
  canInterrupt: boolean
  start(): Promise<void>
  stop(): void
}

/** Turns a speech probability out of the VAD worker, or works one out from loudness if the model couldn't load. */
interface Detector {
  probability(frame: Float32Array): Promise<number>
  close(): void
}

/** Silero VAD in its worker, waiting for each frame's answer. */
async function sileroDetector(): Promise<Detector> {
  const worker = new Worker(new URL('./vad.worker.ts', import.meta.url), { type: 'module' })
  const waiting = new Map<number, (probability: number) => void>()
  let nextId = 1
  let failed: string | null = null
  const ready = new Promise<void>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<{ type: string; id?: number; probability?: number; message?: string }>) => {
      const message = event.data
      if (message.type === 'ready') resolve()
      else if (message.type === 'speech' && message.id) {
        waiting.get(message.id)?.(message.probability ?? 0)
        waiting.delete(message.id)
      } else if (message.type === 'error') {
        failed = message.message ?? 'The voice detector failed'
        reject(new Error(failed))
        for (const done of waiting.values()) done(0)
        waiting.clear()
      }
    }
  })
  worker.postMessage({ type: 'load' })
  try {
    await ready
  } catch (error) {
    worker.terminate()
    throw error
  }
  return {
    probability: (frame) =>
      failed
        ? Promise.resolve(0)
        : new Promise((resolve) => {
            const id = nextId++
            waiting.set(id, resolve)
            worker.postMessage({ type: 'frame', id, audio: frame }, [frame.buffer])
          }),
    close: () => worker.terminate()
  }
}

/** Loudness against the room's own noise: rougher than Silero (typing counts as talking), but needs no model. */
function loudnessDetector(): Detector {
  let floor = 0.005
  return {
    probability: async (frame) => {
      let sum = 0
      for (const sample of frame) sum += sample * sample
      const rms = Math.sqrt(sum / frame.length)
      floor = rms < floor ? rms : floor * 0.999 + rms * 0.001
      return rms > Math.max(0.015, floor * 4) ? 0.9 : 0.05
    },
    close: () => undefined
  }
}

/**
 * Talk mode for one conversation: the microphone stays open, and each time you finish talking what you said is
 * transcribed and handed to `onSaid`, as a message to send. Talking while a reply is read stops it, where the mic
 * won't hear the voice itself.
 */
export function useTalk(onSaid: (text: string) => void): Talk {
  const voice = useVoice()
  const [state, setStateNow] = useState<TalkState>('off')
  const stateRef = useRef<TalkState>('off')
  const setState = (next: TalkState): void => {
    stateRef.current = next
    setStateNow(next)
  }
  const [level, setLevel] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const session = useRef<{ close: () => void } | null>(null)
  // The latest of everything the audio callback reads, as it outlives renders.
  const latest = useRef({ voice, onSaid })
  latest.current = { voice, onSaid }
  const canInterrupt = voice.playsInApp || voice.settings.talkHeadphones
  const interrupt = useRef(canInterrupt)
  interrupt.current = canInterrupt
  const turns = useRef<TurnDetector | null>(null)
  useEffect(() => turns.current?.setPause(voice.settings.talkPause), [voice.settings.talkPause])

  const stop = useCallback((): void => {
    session.current?.close()
    session.current = null
    turns.current?.reset()
    setLevel(0)
    setState('off')
  }, [])
  useEffect(() => stop, [stop])

  // While a system voice reads through the speakers, talk mode waits for it; it listens again once it's done.
  useEffect(() => {
    if (state === 'listening' && voice.speaking && !canInterrupt) setState('paused')
    else if (state === 'paused' && (!voice.speaking || canInterrupt)) setState('listening')
  }, [state, voice.speaking, canInterrupt])

  const start = useCallback(async (): Promise<void> => {
    if (session.current) return
    setError(null)
    setState('starting')
    latest.current.voice.warm()
    let stream: MediaStream
    try {
      const deviceId = latest.current.voice.settings.microphoneId
      stream = await navigator.mediaDevices.getUserMedia({ audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    } catch (caught) {
      setError(caught instanceof DOMException && caught.name === 'NotFoundError' ? 'No microphone found' : (caught as Error).message)
      setState('off')
      return
    }
    let detector: Detector
    try {
      detector = await sileroDetector()
    } catch {
      detector = loudnessDetector()
    }
    const audio = new AudioContext({ sampleRate: SAMPLE_RATE })
    const source = audio.createMediaStreamSource(stream)
    const processor = audio.createScriptProcessor(FRAME, 1, 1)
    const detect = new TurnDetector({ pauseMs: latest.current.voice.settings.talkPause })
    turns.current = detect
    let closed = false
    // Frames are judged in order, one at a time, so a slow answer never reorders them.
    let queue = Promise.resolve()
    let peak = 0
    let frames = 0
    processor.onaudioprocess = (event) => {
      const frame = new Float32Array(event.inputBuffer.getChannelData(0))
      for (const sample of frame) peak = Math.max(peak, Math.abs(sample))
      // The meter moves about ten times a second, not with every frame.
      if (++frames % 3 === 0) {
        setLevel(Math.min(1, peak * 2))
        peak = 0
      }
      const copy = new Float32Array(frame)
      queue = queue.then(async () => {
        const probability = await detector.probability(frame)
        if (closed) return
        const now = stateRef.current
        const listening = now !== 'paused' && now !== 'starting'
        const turn = detect.push(probability, copy, listening)
        if (turn?.type === 'start') {
          // Talking over a reply stops it, as it would in a conversation, along with the rest of one still being
          // written: it shouldn't start talking over you either.
          latest.current.voice.stopSpeaking()
          setState('hearing')
        } else if (turn?.type === 'drop') {
          setState('listening')
        } else if (turn?.type === 'end') {
          setState('transcribing')
          try {
            const text = (await latest.current.voice.transcribe(turn.audio)).trim()
            if (!closed && !isNoise(text)) latest.current.onSaid(text)
          } catch (caught) {
            setError((caught as Error).message)
          }
          if (!closed) setState(detect.hearing ? 'hearing' : 'listening')
        }
      })
    }
    source.connect(processor)
    processor.connect(audio.destination)
    session.current = {
      close: () => {
        closed = true
        processor.onaudioprocess = null
        processor.disconnect()
        source.disconnect()
        stream.getTracks().forEach((track) => track.stop())
        void audio.close()
        detector.close()
      }
    }
    setState('listening')
  }, [])

  return { state, level, error, canInterrupt, start, stop }
}
