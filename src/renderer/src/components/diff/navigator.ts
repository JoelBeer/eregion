import type { NavStatus } from '@shared/nav'

/**
 * The diff viewer that's open, which jumps to other files go to. Kept apart from the Monaco code so the viewer can
 * set it without loading Monaco.
 */
export interface Navigator {
  subject: string
  /** Opens a file of a repo at a line: as a diff if it changed, otherwise in the file view. */
  open(repo: string, path: string, line: number, column: number): void
  /** A short note for the status line ("Showing text matches, which may not be exact"), or null to clear it. */
  notice(text: string | null): void
  /** The language server's state per repo: hovers only ask a server that's already running. */
  status(repo: string): NavStatus | undefined
}

let active: Navigator | null = null

export function setNavigator(navigator: Navigator | null): void {
  active = navigator
}

export function getNavigator(): Navigator | null {
  return active
}
