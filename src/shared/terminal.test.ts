import { describe, expect, it } from 'vitest'
import { foregroundProgram, localeName, tabLabel, terminalEnvironment, terminalKey, type KeyLike } from './terminal'

describe('terminalEnvironment', () => {
  const options = { appVersion: '0.1.0', locale: 'en-GB' }

  it("drops other terminals' variables and sets Eregion's", () => {
    const env = terminalEnvironment({ HOME: '/Users/joel', PATH: '/usr/bin', TERM_PROGRAM: 'iTerm.app', ITERM_SESSION_ID: 'x', VSCODE_PID: '1', COLORTERM: '24bit', TMUX: '/tmp/t', P9K_TTY: 'old', LANG: 'en_GB.UTF-8' }, options)
    expect(env).toEqual({
      HOME: '/Users/joel',
      PATH: '/usr/bin',
      LANG: 'en_GB.UTF-8',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM: 'Eregion',
      TERM_PROGRAM_VERSION: '0.1.0',
      EREGION_TERMINAL: '1'
    })
  })

  it('sets a UTF-8 LANG only when no locale is set', () => {
    expect(terminalEnvironment({}, options).LANG).toBe('en_GB.UTF-8')
    expect(terminalEnvironment({ LC_ALL: 'C' }, options).LANG).toBeUndefined()
    expect(terminalEnvironment({}, { appVersion: '1', locale: 'weird' }).LANG).toBe('en_US.UTF-8')
  })

  it('reads locales', () => {
    expect(localeName('en-GB')).toBe('en_GB')
    expect(localeName('pt_br')).toBe('pt_BR')
    expect(localeName('')).toBe('en_US')
  })
})

describe('labels and programs', () => {
  it('adds the running program', () => {
    expect(tabLabel('PP-123 · api', null)).toBe('PP-123 · api')
    expect(tabLabel('PP-123 · api', 'vim')).toBe('PP-123 · api — vim')
  })

  it('treats the shell itself as no program', () => {
    expect(foregroundProgram('zsh', '/bin/zsh')).toBeNull()
    expect(foregroundProgram('-zsh', '/bin/zsh')).toBeNull()
    expect(foregroundProgram('wsl.exe', 'wsl.exe')).toBeNull()
    expect(foregroundProgram('vim', '/bin/zsh')).toBe('vim')
    expect(foregroundProgram('/usr/local/bin/node', '/bin/zsh')).toBe('node')
  })
})

describe('terminalKey', () => {
  const key = (overrides: Partial<KeyLike>): KeyLike => ({ key: '', code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...overrides })

  it('toggles with Ctrl+` by the key, on any layout and platform', () => {
    // On a UK Mac keyboard the key left of Z types §, but its code is still Backquote.
    expect(terminalKey(key({ key: '§', code: 'Backquote', ctrlKey: true }), 'darwin')).toBe('toggle')
    expect(terminalKey(key({ key: '`', code: 'Backquote', ctrlKey: true }), 'linux')).toBe('toggle')
    expect(terminalKey(key({ key: '~', code: 'Backquote', ctrlKey: true, shiftKey: true }), 'win32')).toBe('new')
    expect(terminalKey(key({ key: '`', code: 'Backquote', metaKey: true }), 'darwin')).toBeNull()
  })

  it('copies and pastes with Cmd on macOS, leaving Ctrl to the shell', () => {
    expect(terminalKey(key({ key: 'c', metaKey: true }), 'darwin')).toBe('copy')
    expect(terminalKey(key({ key: 'v', metaKey: true }), 'darwin')).toBe('paste')
    expect(terminalKey(key({ key: 'k', metaKey: true }), 'darwin')).toBe('clear')
    expect(terminalKey(key({ key: 'c', ctrlKey: true }), 'darwin')).toBeNull()
    expect(terminalKey(key({ key: '{', code: 'BracketLeft', metaKey: true, shiftKey: true }), 'darwin')).toBe('previous-tab')
  })

  it('uses Ctrl+Shift elsewhere, so Ctrl+C, P, T and [ reach the shell', () => {
    expect(terminalKey(key({ key: 'C', ctrlKey: true, shiftKey: true }), 'linux')).toBe('copy')
    for (const letter of ['c', 'p', 't', '[']) expect(terminalKey(key({ key: letter, ctrlKey: true }), 'linux')).toBeNull()
    expect(terminalKey(key({ key: 'PageDown', ctrlKey: true }), 'win32')).toBe('next-tab')
  })
})
