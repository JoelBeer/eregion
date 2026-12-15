import { spawn, type ChildProcess } from 'node:child_process'
import type { ExecResult } from './types'

export interface StartOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  input?: string
  /** Stops the process and everything it started when aborted. */
  signal?: AbortSignal
  /** Starts the process in its own group, so the whole group can be stopped (not on Windows). */
  group?: boolean
}

/** The exit code a command stopped by its signal resolves with, as a shell reports Ctrl-C. */
export const STOPPED_CODE = 130

export function start(file: string, args: string[], options: StartOptions = {}): ChildProcess {
  return spawn(file, args, { cwd: options.cwd, env: options.env, windowsHide: true, detached: Boolean(options.group) && process.platform !== 'win32' })
}

/**
 * Stops a process and its children. On Linux and macOS that's its process group; through WSL interop this also ends
 * Windows programs the group started. On Windows, taskkill takes the tree.
 */
function stopTree(child: ChildProcess, grouped: boolean): void {
  if (!child.pid) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }).on('error', () => child.kill())
    return
  }
  try {
    if (grouped) process.kill(-child.pid, 'SIGTERM')
    else child.kill('SIGTERM')
  } catch {
    child.kill('SIGTERM')
  }
}

/** Runs a process to completion. A missing executable resolves with code 127 instead of throwing. */
export function collect(file: string, args: string[], options: StartOptions = {}): Promise<ExecResult> {
  if (options.signal?.aborted) return Promise.resolve({ code: STOPPED_CODE, stdout: '', stderr: 'Stopped' })
  return new Promise((resolve) => {
    const grouped = Boolean(options.signal) && process.platform !== 'win32'
    const child = start(file, args, { ...options, group: grouped })
    let stdout = ''
    let stderr = ''
    let stopped = false
    const timer = options.timeoutMs ? setTimeout(() => child.kill(), options.timeoutMs) : undefined
    const onAbort = (): void => {
      stopped = true
      stopTree(child, grouped)
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    const finish = (result: ExecResult): void => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      resolve(stopped ? { code: STOPPED_CODE, stdout: result.stdout, stderr: `${result.stderr}${result.stderr ? '\n' : ''}Stopped` } : result)
    }

    child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')))
    child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')))
    child.on('error', (error: NodeJS.ErrnoException) => finish({ code: error.code === 'ENOENT' ? 127 : 1, stdout, stderr: stderr || error.message }))
    child.on('close', (code) => finish({ code: code ?? 1, stdout, stderr }))
    if (options.input !== undefined) {
      child.stdin?.on('error', () => undefined)
      child.stdin?.end(options.input)
    } else {
      child.stdin?.end()
    }
  })
}
