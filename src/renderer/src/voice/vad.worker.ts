import { AutoModel, Tensor, env, type PreTrainedModel } from '@huggingface/transformers'

/**
 * Silero VAD in a worker: how likely each 32 ms of audio (512 samples at 16 kHz) is to be someone talking, so talk
 * mode knows when you start and stop. The model is about 2 MB, downloaded once from Hugging Face and kept in the
 * app's cache like Whisper's.
 */
env.allowLocalModels = false

const scope = self as unknown as { postMessage(message: unknown): void; onmessage: ((event: MessageEvent<Request>) => void) | null }

type Request = { type: 'load' } | { type: 'frame'; id: number; audio: Float32Array } | { type: 'reset' }

const SAMPLE_RATE = 16_000

let model: Promise<PreTrainedModel> | null = null
const rate = new Tensor('int64', [BigInt(SAMPLE_RATE)], [])
let state = new Tensor('float32', new Float32Array(2 * 128), [2, 1, 128])

function load(): Promise<PreTrainedModel> {
  model ??= AutoModel.from_pretrained('onnx-community/silero-vad', { config: { model_type: 'custom' } as never, dtype: 'fp32' })
  return model
}

scope.onmessage = async (event: MessageEvent<Request>) => {
  const request = event.data
  try {
    if (request.type === 'load') {
      await load()
      scope.postMessage({ type: 'ready' })
    } else if (request.type === 'reset') {
      state = new Tensor('float32', new Float32Array(2 * 128), [2, 1, 128])
    } else if (request.type === 'frame') {
      const vad = await load()
      const output = (await vad({ input: new Tensor('float32', request.audio, [1, request.audio.length]), sr: rate, state })) as { output: Tensor; stateN: Tensor }
      state = output.stateN
      scope.postMessage({ type: 'speech', id: request.id, probability: (output.output.data as Float32Array)[0] })
    }
  } catch (error) {
    model = null
    scope.postMessage({ type: 'error', message: (error as Error).message })
  }
}
