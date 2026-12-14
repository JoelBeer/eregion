/**
 * Qwen voice: Alibaba's Qwen3-TTS, an optional voice for replies read aloud. It runs on this Mac through mlx-audio
 * (Apple's MLX), in a Python of Eregion's own that Settings › Voice installs and removes. Only Macs with Apple
 * chips can run it.
 */

/** The 0.6B CustomVoice model at 8 bits: the size that keeps up with speech on a plain M2. */
export const QWEN_MODEL = 'mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-8bit'

/** mlx-audio's version, pinned so an install today runs the same as one tested. */
export const MLX_AUDIO_VERSION = '0.6.9'

/** What the install downloads: Python and mlx-audio (about 0.4 GB), and the model (about 2 GB). */
export const QWEN_DOWNLOAD = 'about 2.5 GB'

/** The model's files on Hugging Face, in bytes, for the download's progress bar. */
export const QWEN_MODEL_BYTES = 1_973_575_388

export type QwenVoiceStatus =
  | { state: 'unsupported'; reason: string }
  | { state: 'missing' }
  /** `progress` is 0 to 1 for the model download, null for steps that can't say. */
  | { state: 'installing'; step: string; progress: number | null }
  /** `running` is whether the model is in memory, ready to speak at once. */
  | { state: 'installed'; running: 'stopped' | 'starting' | 'ready'; voices: string[]; sizeMb: number | null }
  | { state: 'failed'; error: string }

/**
 * The model's voices, by the language each was recorded in; every one speaks all of the model's languages, with
 * something of its own accent. "Hear it" in Settings is the way to choose.
 */
export const QWEN_VOICES: { id: string; label: string }[] = [
  { id: 'Ryan', label: 'Ryan · English' },
  { id: 'Aiden', label: 'Aiden · English' },
  { id: 'Vivian', label: 'Vivian · Chinese' },
  { id: 'Serena', label: 'Serena · Chinese' },
  { id: 'Uncle_Fu', label: 'Uncle Fu · Chinese' },
  { id: 'Dylan', label: 'Dylan · Chinese, Beijing' },
  { id: 'Eric', label: 'Eric · Chinese, Sichuan' },
  { id: 'Ono_Anna', label: 'Ono Anna · Japanese' },
  { id: 'Sohee', label: 'Sohee · Korean' }
]

export const DEFAULT_QWEN_VOICE = 'Ryan'

/** A voice's name for a list; one the model has that isn't listed here keeps its own. */
export function qwenVoiceLabel(id: string): string {
  return QWEN_VOICES.find((voice) => voice.id.toLowerCase() === id.toLowerCase())?.label ?? id.replace(/_/g, ' ')
}

/** Qwen3-TTS's name for a Whisper language code; 'auto' for one it doesn't speak, such as Dutch. */
export function qwenLanguage(code: string): string {
  const names: Record<string, string> = { en: 'english', de: 'german', es: 'spanish', fr: 'french', it: 'italian', pt: 'portuguese', zh: 'chinese', ja: 'japanese', ko: 'korean', ru: 'russian' }
  return names[code] ?? 'auto'
}

/** Audio for one sentence, sent from the main process as it's made: 16-bit samples, then done or an error. */
export type VoiceAudio = { id: number; pcm: Uint8Array; rate: number } | { id: number; done: true } | { id: number; error: string }

/** The voice service's audio, on its own channel (Electron only). */
export interface VoiceBridge {
  onAudio(listener: (audio: VoiceAudio) => void): () => void
}
