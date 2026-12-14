import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { API_METHODS, type EregionBridge, type EregionEvent, type WindowControls } from '@shared/api'
import type { TerminalBridge, TerminalMessage } from '@shared/terminal'
import type { VoiceAudio, VoiceBridge } from '@shared/qwenVoice'

const bridge = Object.fromEntries(API_METHODS.map((method) => [method, (...args: unknown[]) => ipcRenderer.invoke('api', method, args)])) as Record<
  string,
  unknown
>

bridge.onEvent = (listener: (event: EregionEvent) => void) => {
  const handler = (_event: IpcRendererEvent, payload: EregionEvent): void => listener(payload)
  ipcRenderer.on('event', handler)
  return () => {
    ipcRenderer.removeListener('event', handler)
  }
}

contextBridge.exposeInMainWorld('eregion', bridge as unknown as EregionBridge)

/** The title bar's window buttons. Only Electron has them; the web preview leaves this out. */
const windowControls: WindowControls = {
  minimize: () => ipcRenderer.invoke('window', 'minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window', 'toggle-maximize'),
  close: () => ipcRenderer.invoke('window', 'close'),
  isMaximized: () => ipcRenderer.invoke('window', 'is-maximized'),
  onMaximizedChange: (listener) => {
    const handler = (_event: IpcRendererEvent, payload: { maximized: boolean }): void => listener(payload.maximized)
    ipcRenderer.on('window', handler)
    return () => {
      ipcRenderer.removeListener('window', handler)
    }
  }
}

contextBridge.exposeInMainWorld('eregionWindow', windowControls)

/** The terminal panel's shells. Output has its own channel, too busy for the general one every screen listens to. */
const terminal: TerminalBridge = {
  open: (place, size) => ipcRenderer.invoke('terminal', 'open', [place, size]),
  list: () => ipcRenderer.invoke('terminal', 'list', []),
  places: (place) => ipcRenderer.invoke('terminal', 'places', [place]),
  write: (id, data) => ipcRenderer.send('terminal-input', id, data),
  resize: (id, cols, rows) => ipcRenderer.send('terminal-resize', id, cols, rows),
  ack: (id, bytes) => ipcRenderer.send('terminal-ack', id, bytes),
  close: (id, force) => ipcRenderer.invoke('terminal', 'close', [id, force === true]),
  restart: (id, size) => ipcRenderer.invoke('terminal', 'restart', [id, size]),
  rename: (id, label) => ipcRenderer.invoke('terminal', 'rename', [id, label]),
  onMessage: (listener) => {
    const handler = (_event: IpcRendererEvent, message: TerminalMessage): void => listener(message)
    ipcRenderer.on('terminal', handler)
    return () => {
      ipcRenderer.removeListener('terminal', handler)
    }
  }
}

contextBridge.exposeInMainWorld('eregionTerminal', terminal)

/** The Qwen voice's audio: its own channel, as it carries sound as it's made. */
const voice: VoiceBridge = {
  onAudio: (listener) => {
    const handler = (_event: IpcRendererEvent, audio: VoiceAudio): void => listener(audio)
    ipcRenderer.on('voice-audio', handler)
    return () => {
      ipcRenderer.removeListener('voice-audio', handler)
    }
  }
}

contextBridge.exposeInMainWorld('eregionVoice', voice)
