import { spawn, type IPty } from 'node-pty'

/** A shell on a pseudo-terminal. The only place that imports node-pty, as `process.ts` is for child_process. */
export interface Pty {
  readonly pid: number
  /** The program in the foreground (`vim`), or the shell's own name at the prompt. */
  readonly process: string
  /** The shell it runs, to tell it apart from a program. */
  readonly shell: string
  onData(listener: (data: string) => void): void
  onExit(listener: (exit: { code: number; signal?: number }) => void): void
  write(data: string): void
  resize(cols: number, rows: number): void
  pause(): void
  resume(): void
  /** Hangs up, as closing a terminal window does. */
  kill(): void
}

export interface TerminalOptions {
  /** A path inside the runtime. */
  cwd: string
  cols: number
  rows: number
  appVersion: string
  /** Electron's locale (`en-GB`), for LANG when none is set. */
  locale: string
}

export interface PtyStart {
  file: string
  args: string[]
  cwd?: string
  env: Record<string, string>
  cols: number
  rows: number
}

/** The node-pty `spawn`, swapped for a fake in tests. */
export type PtySpawn = (file: string, args: string[], options: { name: string; cwd?: string; env: Record<string, string>; cols: number; rows: number }) => IPty

export function startPty(start: PtyStart, spawnPty: PtySpawn = spawn): Pty {
  const pty = spawnPty(start.file, start.args, { name: 'xterm-256color', cwd: start.cwd, env: start.env, cols: Math.max(2, start.cols), rows: Math.max(1, start.rows) })
  return {
    pid: pty.pid,
    get process() {
      try {
        return pty.process
      } catch {
        return start.file
      }
    },
    shell: start.file,
    onData: (listener) => void pty.onData(listener),
    onExit: (listener) => void pty.onExit(({ exitCode, signal }) => listener({ code: exitCode, signal: signal || undefined })),
    write: (data) => pty.write(data),
    resize: (cols, rows) => {
      try {
        pty.resize(Math.max(2, cols), Math.max(1, rows))
      } catch {
        // Resizing a terminal that has just exited throws; there's nothing left to resize.
      }
    },
    pause: () => pty.pause(),
    resume: () => pty.resume(),
    kill: () => {
      try {
        pty.kill('SIGHUP')
      } catch {
        try {
          pty.kill()
        } catch {
          // Already gone.
        }
      }
    }
  }
}
