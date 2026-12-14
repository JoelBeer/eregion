import type { EregionBridge, WindowControls } from '@shared/api'
import type { TerminalBridge } from '@shared/terminal'
import type { VoiceBridge } from '@shared/qwenVoice'

declare global {
  interface Window {
    eregion: EregionBridge
    /** Only in Electron: the web preview has no window to control. */
    eregionWindow?: WindowControls
    /** Only in Electron: the terminal panel's shells. */
    eregionTerminal?: TerminalBridge
    /** Only in Electron: the Qwen voice's audio. */
    eregionVoice?: VoiceBridge
  }
}

export {}
