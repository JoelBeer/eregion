/** Voice: dictation with local Whisper or the operating system's own, and replies read aloud. */

import type { SpeakReplies } from './speech'

export type WhisperSize = 'base' | 'small'

/**
 * How Whisper runs. On the graphics chip (WebGPU) it's far quicker: on an M2, Base took 0.8 s for a 7.7 s clip,
 * against 3.1 s on the processor (and 14 s for the first clip after loading). There the encoder runs at fp16 when
 * the chip supports it (as quick as fp32 and a smaller download), and the decoder at q4 (twice as quick as q8).
 * The processor runs q8 throughout.
 */
export type WhisperPrecision = 'q8' | 'fp16+q4' | 'fp32+q4'

/** What the graphics chip can do, as far as Whisper cares. */
export type GpuSupport = 'none' | 'webgpu' | 'webgpu-f16'

export function whisperPrecision(gpu: GpuSupport): WhisperPrecision {
  return gpu === 'webgpu-f16' ? 'fp16+q4' : gpu === 'webgpu' ? 'fp32+q4' : 'q8'
}

export function whisperDevice(precision: WhisperPrecision): 'webgpu' | 'wasm' {
  return precision === 'q8' ? 'wasm' : 'webgpu'
}

/** The dtype option transformers.js takes for a precision. */
export function whisperDtype(precision: WhisperPrecision): 'q8' | { encoder_model: 'fp16' | 'fp32'; decoder_model_merged: 'q4' } {
  if (precision === 'q8') return 'q8'
  return { encoder_model: precision === 'fp16+q4' ? 'fp16' : 'fp32', decoder_model_merged: 'q4' }
}

/** The model files a precision needs, to tell whether they're downloaded already. */
export function whisperFiles(precision: WhisperPrecision): string[] {
  if (precision === 'q8') return ['encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx']
  return [precision === 'fp16+q4' ? 'encoder_model_fp16.onnx' : 'encoder_model.onnx', 'decoder_model_merged_q4.onnx']
}

/** Download sizes in MB, from Hugging Face; the English-only and multilingual models are the same size. */
const DOWNLOAD_MB: Record<WhisperSize, Record<WhisperPrecision, number>> = {
  base: { q8: 77, 'fp16+q4': 165, 'fp32+q4': 206 },
  small: { q8: 249, 'fp16+q4': 410, 'fp32+q4': 586 }
}

export function whisperDownload(size: WhisperSize, precision: WhisperPrecision): string {
  return `about ${Math.round(DOWNLOAD_MB[size][precision] / 10) * 10} MB`
}

export interface VoiceSettings {
  /** `whisper` transcribes on this machine; `system` hides the mic button and leaves it to OS dictation. */
  engine: 'whisper' | 'system'
  size: WhisperSize
  /** A Whisper language code; English uses the smaller English-only models. */
  language: string
  /** A microphone's deviceId, or null for the system default. */
  microphoneId: string | null
  /** Send as soon as the hold-to-talk key is let go, instead of leaving the words to edit. */
  sendOnRelease: boolean
  /** When to read agents' replies aloud. */
  speakReplies: SpeakReplies
  /** A system voice's voiceURI, or null for the best one there is for the language. */
  speechVoice: string | null
  /** 1 is the voice's normal speed. */
  speechRate: number
  /** Replies aloud switched off from the sidebar, keeping the choice of when they're read for switching back on. */
  speechMuted: boolean
  /** Which voice reads replies: the system's own, or the Qwen voice once it's installed. */
  speechEngine: 'system' | 'qwen'
  /** The Qwen voice's speaker. */
  qwenVoice: string
  /** Talk mode: how long a pause ends what you're saying and sends it, in ms. */
  talkPause: number
  /** Talk mode: you wear headphones, so the mic can listen while a system voice reads (it would hear itself through speakers). */
  talkHeadphones: boolean
  /** Talk mode: say what the agent is doing while it works ("Run the tests"), so a long wait isn't silent. */
  talkNarrate: boolean
}

export const DEFAULT_VOICE: VoiceSettings = {
  engine: 'whisper',
  size: 'base',
  language: 'en',
  microphoneId: null,
  sendOnRelease: false,
  speakReplies: 'dictated',
  speechVoice: null,
  speechRate: 1,
  speechMuted: false,
  speechEngine: 'system',
  qwenVoice: 'Ryan',
  talkPause: 800,
  talkHeadphones: false,
  talkNarrate: false
}

export const HOLD_TO_TALK = 'Ctrl+Space'

export const WHISPER_SIZES: Record<WhisperSize, { label: string }> = {
  base: { label: 'Base: faster' },
  small: { label: 'Small: more accurate' }
}

export const LANGUAGES: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'de', label: 'German' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'it', label: 'Italian' },
  { code: 'nl', label: 'Dutch' },
  { code: 'pt', label: 'Portuguese' }
]

/** The model for a size and language: English gets the English-only model, which is better at English. */
export function whisperModel(size: WhisperSize, language: string): string {
  return `onnx-community/whisper-${size}${language === 'en' ? '.en' : ''}`
}
