/**
 * Talk mode's turns: from how likely each 32 ms of microphone audio is to be speech (Silero VAD), when you started
 * talking and when you've finished, with what you said as one clip for Whisper.
 */

export interface TurnOptions {
  /** How long a pause ends your turn. */
  pauseMs: number
  frameMs?: number
  /** Speech this likely, for `startFrames` frames in a row, starts a turn; a cough or a click is shorter. */
  startProbability?: number
  startFrames?: number
  /** Within a turn, below this counts as a pause. */
  keepProbability?: number
  /** A turn with less speech than this (a breath, a word to someone else) is dropped. */
  minSpeechMs?: number
  /** Audio kept from just before speech was noticed, so the first syllable isn't cut. */
  prerollMs?: number
  /** A turn this long ends anyway. */
  maxMs?: number
}

export type TurnEvent = { type: 'start' } | { type: 'end'; audio: Float32Array } | { type: 'drop' }

export class TurnDetector {
  private readonly frameMs: number
  private readonly options: Required<TurnOptions>
  private preroll: Float32Array[] = []
  private recording: Float32Array[] | null = null
  private voiced = 0
  private speech = 0
  private silence = 0

  constructor(options: TurnOptions) {
    this.options = { frameMs: 32, startProbability: 0.5, startFrames: 3, keepProbability: 0.35, minSpeechMs: 250, prerollMs: 320, maxMs: 60_000, ...options }
    this.frameMs = this.options.frameMs
  }

  /** Whether a turn is under way. */
  get hearing(): boolean {
    return this.recording !== null
  }

  setPause(pauseMs: number): void {
    this.options.pauseMs = pauseMs
  }

  /**
   * One frame and how likely it is to be speech. With `listening` false (the reply is being read through the
   * speakers, where the mic would hear it), no new turn starts; one under way carries on.
   */
  push(probability: number, frame: Float32Array, listening = true): TurnEvent | null {
    const { startProbability, startFrames, keepProbability, minSpeechMs, prerollMs, pauseMs, maxMs } = this.options
    if (!this.recording) {
      this.preroll.push(frame)
      if (this.preroll.length * this.frameMs > prerollMs) this.preroll.shift()
      this.voiced = listening && probability >= startProbability ? this.voiced + 1 : 0
      if (this.voiced < startFrames) return null
      this.recording = this.preroll
      this.preroll = []
      this.speech = this.voiced
      this.silence = 0
      this.voiced = 0
      return { type: 'start' }
    }
    this.recording.push(frame)
    if (probability >= keepProbability) {
      this.speech++
      this.silence = 0
    } else this.silence++
    if (this.silence * this.frameMs < pauseMs && this.recording.length * this.frameMs < maxMs) return null
    const frames = this.recording
    this.recording = null
    const spoke = this.speech * this.frameMs >= minSpeechMs
    // Most of the pause is left off: Whisper only needs a little quiet at the end.
    const keep = frames.length - Math.max(0, this.silence - Math.round(200 / this.frameMs))
    this.silence = 0
    this.speech = 0
    return spoke ? { type: 'end', audio: join(frames.slice(0, keep)) } : { type: 'drop' }
  }

  /** Forgets any turn under way, such as when talk mode is switched off. */
  reset(): void {
    this.preroll = []
    this.recording = null
    this.voiced = 0
    this.speech = 0
    this.silence = 0
  }
}

function join(frames: Float32Array[]): Float32Array {
  const all = new Float32Array(frames.reduce((sum, frame) => sum + frame.length, 0))
  let at = 0
  for (const frame of frames) {
    all.set(frame, at)
    at += frame.length
  }
  return all
}
