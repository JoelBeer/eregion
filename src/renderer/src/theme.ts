import { useEffect, useState } from 'react'

/** Light, Dark, or whatever the system is set to. */
export type ThemeChoice = 'light' | 'dark' | 'system'
export type Theme = 'light' | 'dark'

const SETTING = 'appearance.theme'
/** Kept in the browser too, so the window opens in the right theme before the settings have loaded. */
const LOCAL = 'eregion.theme'
const EVENT = 'eregion-theme'

const dark = (): MediaQueryList | null => (typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null)

let choice: ThemeChoice = 'light'

export function resolveTheme(value: ThemeChoice): Theme {
  if (value === 'system') return dark()?.matches ? 'dark' : 'light'
  return value
}

function apply(): void {
  const theme = resolveTheme(choice)
  document.documentElement.dataset.theme = theme
  window.dispatchEvent(new CustomEvent(EVENT, { detail: theme }))
}

function valid(value: unknown): value is ThemeChoice {
  return value === 'light' || value === 'dark' || value === 'system'
}

/** Applies the saved theme: at once from the browser's copy, then from the app's setting, and follows the system when set to. */
export function initTheme(): void {
  try {
    const local = localStorage.getItem(LOCAL)
    if (valid(local)) choice = local
  } catch {
    /* No local copy: the setting below still applies. */
  }
  apply()
  dark()?.addEventListener('change', () => {
    if (choice === 'system') apply()
  })
  void window.eregion.getSetting(SETTING, choice).then((saved) => {
    if (valid(saved) && saved !== choice) {
      choice = saved
      remember()
      apply()
    }
  })
}

function remember(): void {
  try {
    localStorage.setItem(LOCAL, choice)
  } catch {
    /* Only the first paint uses it. */
  }
}

export function setThemeChoice(value: ThemeChoice): void {
  choice = value
  remember()
  apply()
  void window.eregion.setSetting(SETTING, value)
}

/** The theme in use (Light or Dark), kept current. */
export function useTheme(): Theme {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'))
  useEffect(() => {
    const on = (event: Event): void => setTheme((event as CustomEvent<Theme>).detail)
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [])
  return theme
}

/** The choice as saved (Light, Dark or System), for the setting itself. */
export function useThemeChoice(): [ThemeChoice, (value: ThemeChoice) => void] {
  const [value, setValue] = useState<ThemeChoice>(choice)
  useEffect(() => {
    const on = (): void => setValue(choice)
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [])
  return [value, setThemeChoice]
}

/** Runs `callback` whenever the theme changes (Monaco redraws its colours). */
export function onThemeChange(callback: (theme: Theme) => void): () => void {
  const on = (event: Event): void => callback((event as CustomEvent<Theme>).detail)
  window.addEventListener(EVENT, on)
  return () => window.removeEventListener(EVENT, on)
}
