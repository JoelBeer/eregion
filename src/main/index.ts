import { join } from 'node:path'
import { userInfo } from 'node:os'
import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, safeStorage, screen, shell } from 'electron'
import { API_METHODS, type EregionApi, type EregionEvent } from '@shared/api'
import { createBackend, type Backend, type Host } from './api'
import { getSetting } from './db'
import type { TerminalPlace } from '@shared/terminal'
import { openDatabase, type Db } from './db'
import { countWaiting, findHelmTiles, HelmTile } from './helmTile'
import { openUrl } from './openUrl'
import { useLoginEnvironment } from './runner/environment'

let db: Db
let backend: Backend | null = null
let helmTile: HelmTile | null = null
let mainWindow: BrowserWindow | null = null
// One Eregion at a time: they would share the database. Opening it again brings this window back.
const firstInstance = app.requestSingleInstanceLock()
if (!firstInstance) app.quit()

function databasePath(): string {
  return join(app.getPath('userData'), 'eregion.db')
}

/** The anvil, for the window and taskbar. Packaged apps carry their own icon. */
function iconPath(): string | undefined {
  return app.isPackaged ? undefined : join(__dirname, '../../build/icon.png')
}

const onMac = process.platform === 'darwin'

function createWindow(): void {
  // Frameless, with the app's own title bar: the name and the window buttons on one row. (Inside WSL this
  // needs Wayland mode, from scripts/electron-flags.mjs; under X11, WSLg covers the top of a frameless window
  // with an invisible title strip of its own that takes every click.) On macOS the bar keeps the system's
  // traffic lights, inset into it, in place of the app's own buttons.
  const customTitleBar = true
  const query = { frame: !customTitleBar ? 'native' : onMac ? 'mac' : 'app' }
  // Fill the screen even where a maximise request is ignored.
  const area = screen.getPrimaryDisplay().workAreaSize
  mainWindow = new BrowserWindow({
    width: Math.max(960, area.width),
    height: Math.max(640, area.height),
    minWidth: 960,
    minHeight: 640,
    frame: !customTitleBar || onMac,
    ...(onMac && customTitleBar ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 13 } } : {}),
    backgroundColor: '#0B6594',
    title: 'Eregion',
    icon: iconPath(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true
    }
  })

  // Shown at once rather than on ready-to-show: under Wayland (inside WSL) a window that was never shown gets
  // no frames from the compositor, so the page may never paint, ready-to-show never comes and the window never
  // appears. The background colour covers the moment before the page draws.
  mainWindow.maximize()
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  const sendMaximized = (): void => mainWindow?.webContents.send('window', { maximized: mainWindow.isMaximized() })
  mainWindow.on('maximize', sendMaximized)
  mainWindow.on('unmaximize', sendMaximized)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void openUrl(url, (link) => shell.openExternal(link))
    return { action: 'deny' }
  })
  // Linear issues assigned while you were away show up as soon as you come back.
  mainWindow.on('focus', () => void backend?.issueSync.syncAll().catch(() => undefined))

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(`${process.env.ELECTRON_RENDERER_URL}?${new URLSearchParams(query)}`)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'), { query })
  }
}

const host: Host = {
  get appVersion() {
    return app.getVersion()
  },
  get databasePath() {
    return databasePath()
  },
  async pickFolder() {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'], title: 'Choose a repo folder' })
    return result.canceled ? null : result.filePaths[0]
  },
  async pickSaveFile(defaultName) {
    const result = await dialog.showSaveDialog({ defaultPath: defaultName, filters: [{ name: 'Eregion project', extensions: ['json'] }] })
    return result.canceled || !result.filePath ? null : result.filePath
  },
  async pickOpenFile() {
    const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Eregion project', extensions: ['json'] }] })
    return result.canceled ? null : result.filePaths[0]
  },
  async openExternal(url) {
    await openUrl(url, (link) => shell.openExternal(link))
  },
  emit(event: EregionEvent) {
    mainWindow?.webContents.send('event', event)
    if (event.type === 'ticket-changed' || event.type === 'reviews-changed') helmTile?.changed()
  },
  notify(title, body) {
    if (Notification.isSupported() && !mainWindow?.isFocused()) new Notification({ title, body }).show()
  },
  userName: userInfo().username,
  sendTerminal(message) {
    mainWindow?.webContents.send('terminal', message)
  },
  sendVoiceAudio(audio) {
    mainWindow?.webContents.send('voice-audio', audio)
  },
  get locale() {
    return app.getLocale()
  },
  // Linear tokens are encrypted with the OS keychain where there is one (on Linux without a keyring, Electron falls back to a fixed key).
  secrets: {
    encrypt: (text) => (safeStorage.isEncryptionAvailable() ? `enc:${safeStorage.encryptString(text).toString('base64')}` : text),
    decrypt: (text) => (text.startsWith('enc:') ? safeStorage.decryptString(Buffer.from(text.slice(4), 'base64')) : text)
  }
}

function registerIpc(api: EregionApi): void {
  const allowed = new Set<string>(API_METHODS)
  ipcMain.handle('api', async (_event, method: string, args: unknown[]) => {
    if (!allowed.has(method)) throw new Error(`Unknown API method: ${method}`)
    const handler = api[method as keyof EregionApi] as (...params: unknown[]) => Promise<unknown>
    return handler(...args)
  })
  // The terminal panel. Keys, sizes and acknowledgements are fire-and-forget, so they arrive in order; the manager
  // checks each one (a known tab, a string, at most 1 MB) and drops the rest.
  ipcMain.handle('terminal', async (_event, method: string, args: unknown[]) => {
    const terminals = backend?.terminals
    if (!terminals) throw new Error('Eregion is still starting')
    switch (method) {
      case 'open':
        return terminals.open(args[0] as TerminalPlace, args[1] as { cols: number; rows: number })
      case 'list':
        return terminals.list()
      case 'places':
        return terminals.places(args[0] as TerminalPlace)
      case 'close':
        return terminals.close(String(args[0]), args[1] === true)
      case 'restart':
        return terminals.restart(String(args[0]), args[1] as { cols: number; rows: number })
      case 'rename':
        return terminals.rename(String(args[0]), String(args[1]))
      default:
        throw new Error(`Unknown terminal method: ${method}`)
    }
  })
  ipcMain.on('terminal-input', (_event, id: unknown, data: unknown) => backend?.terminals.write(id, data))
  ipcMain.on('terminal-resize', (_event, id: unknown, cols: unknown, rows: unknown) => backend?.terminals.resize(id, cols, rows))
  ipcMain.on('terminal-ack', (_event, id: unknown, bytes: unknown) => backend?.terminals.ack(id, bytes))
  // The title bar's buttons.
  ipcMain.handle('window', (_event, action: 'minimize' | 'toggle-maximize' | 'close' | 'is-maximized') => {
    if (!mainWindow) return false
    if (action === 'minimize') mainWindow.minimize()
    if (action === 'toggle-maximize') {
      if (mainWindow.isMaximized()) mainWindow.unmaximize()
      else mainWindow.maximize()
    }
    if (action === 'close') mainWindow.close()
    return mainWindow.isMaximized()
  })
}

app.on('second-instance', () => {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
})

app.whenReady().then(async () => {
  if (!firstInstance) return
  // Commands run with the PATH and variables of the user's own terminal, even when the app is opened from the Dock.
  await useLoginEnvironment()
  // No File / Edit / View menu: everything lives in the app itself. macOS keeps the app, Edit and Window
  // menus, which is where Cmd+C, Cmd+V, Cmd+Q and the rest come from.
  Menu.setApplicationMenu(onMac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null)
  const icon = iconPath()
  if (onMac && icon) app.dock?.setIcon(icon)
  db = openDatabase(databasePath())
  // In development, EREGION_FAKE_SCRIPT swaps every agent for the scripted stand-in, with worktrees in the data
  // folder, as the web preview does, so the app can be tried end to end without real agents. A packaged app ignores it.
  const fake = !app.isPackaged && process.env.EREGION_FAKE_SCRIPT ? ['node', join(app.getAppPath(), 'src', 'main', 'testing', 'fake-claude.mjs')] : undefined
  backend = createBackend(db, host, { timers: true, ...(fake ? { agentCommand: () => fake, workspaceRoot: join(app.getPath('userData'), 'workspaces') } : {}) })
  registerIpc(backend.api)
  createWindow()
  // The scripted stand-in's tickets aren't real, so they don't belong on anyone's dashboard.
  if (!fake) {
    const running = backend
    helmTile = new HelmTile(
      () => findHelmTiles(app.getPath('appData')),
      () => countWaiting(running)
    )
    void helmTile.start()
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

let quitting = false
app.on('before-quit', (event) => {
  if (quitting || !backend) return
  // Programs still running in a terminal: ask before stopping them, unless that's switched off.
  const running = backend.terminals.runningPrograms()
  if (running.length > 0 && getSetting(db, 'terminal.askBeforeQuit', true)) {
    const list = running.map((item) => `${item.program} in ${item.label}`).join(', ')
    const answer = dialog.showMessageBoxSync(mainWindow ?? (undefined as unknown as BrowserWindow), {
      type: 'question',
      buttons: ['Quit', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `${running.length === 1 ? '1 terminal has a program' : `${running.length} terminals have programs`} running: ${list}. Quit anyway?`
    })
    if (answer !== 0) {
      event.preventDefault()
      return
    }
  }
  // Stop the services Eregion started (dev servers and the like) before the app goes.
  event.preventDefault()
  quitting = true
  helmTile?.stop()
  void backend.shutdown().finally(() => app.quit())
})

app.on('will-quit', () => {
  db?.close()
})
