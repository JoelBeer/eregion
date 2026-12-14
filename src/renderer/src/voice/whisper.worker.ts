import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers'
import { whisperDevice, whisperDtype, type WhisperPrecision } from '@shared/voice'

/**
 * Whisper in a worker, so transcribing never freezes the window. Models download from Hugging Face
 * the first time they're loaded and stay in the app's cache; nothing else leaves the machine.
 */
env.allowLocalModels = false

/** The worker's own scope: the renderer's DOM types would want a target origin on postMessage. */
const scope = self as unknown as { postMessage(message: unknown): void; onmessage: ((event: MessageEvent<Request>) => void) | null }

type Request = { type: 'load'; model: string; precision: WhisperPrecision } | { type: 'transcribe'; id: number; audio: Float32Array; language: string }

interface Loaded {
  asr: AutomaticSpeechRecognitionPipeline
  /** What it ended up running at: q8 on the processor when the graphics chip couldn't run the model. */
  precision: WhisperPrecision
}

/** The model being loaded, or loaded; a transcription asked for while it loads waits for it. */
let loading: { model: string; wanted: WhisperPrecision; asr: Promise<Loaded> } | null = null

function open(model: string, precision: WhisperPrecision): Promise<AutomaticSpeechRecognitionPipeline> {
  return pipeline('automatic-speech-recognition', model, {
    device: whisperDevice(precision),
    dtype: whisperDtype(precision),
    progress_callback: (progress: { status: string; file?: string; loaded?: number; total?: number }) => {
      if (progress.status === 'progress' && progress.total) scope.postMessage({ type: 'progress', file: progress.file, loaded: progress.loaded, total: progress.total })
    }
  }) as Promise<AutomaticSpeechRecognitionPipeline>
}

function load(model: string, wanted: WhisperPrecision): Promise<Loaded> {
  if (loading?.model === model && loading.wanted === wanted) return loading.asr
  const asr = (async (): Promise<Loaded> => {
    let loaded: Loaded | null = null
    if (wanted !== 'q8') {
      try {
        loaded = { asr: await open(model, wanted), precision: wanted }
      } catch {
        // A graphics chip that can't run every operation: the processor always can.
      }
    }
    loaded ??= { asr: await open(model, 'q8'), precision: 'q8' }
    // The first transcription after loading is the slow one (14 s against 3 s on the processor), so it's spent
    // on a second of silence here rather than on the first thing you say.
    await loaded.asr(new Float32Array(16_000))
    return loaded
  })()
  const entry = { model, wanted, asr }
  // A quicker version of the model that's loaded already (the graphics chip's, downloading): the loaded one keeps
  // transcribing until it's ready.
  const previous = loading
  if (previous?.model === model) {
    asr.then(
      () => {
        if (loading === previous) loading = entry
      },
      () => undefined
    )
  } else {
    loading = entry
    asr.catch(() => {
      if (loading === entry) loading = null
    })
  }
  return asr
}

scope.onmessage = async (event: MessageEvent<Request>) => {
  const request = event.data
  try {
    if (request.type === 'load') {
      const { precision } = await load(request.model, request.precision)
      scope.postMessage({ type: 'ready', model: request.model, precision, wanted: request.precision })
    } else if (request.type === 'transcribe') {
      if (!loading) throw new Error('Load a Whisper model first')
      const { model } = loading
      const { asr } = await loading.asr
      const english = model.endsWith('.en')
      const output = await asr(request.audio, english ? {} : { language: request.language, task: 'transcribe' })
      const text = (Array.isArray(output) ? output.map((item) => item.text).join(' ') : output.text).trim()
      scope.postMessage({ type: 'text', id: request.id, text })
    }
  } catch (error) {
    scope.postMessage({ type: 'error', id: 'id' in request ? request.id : null, message: (error as Error).message })
  }
}
