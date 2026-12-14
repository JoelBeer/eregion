import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactElement, type ReactNode } from 'react'
import type { AgentEvent } from '@shared/agent'
import { conversationBlocks, describeTools, stepTitle, type ConversationBlock, type ToolCall } from '@shared/conversation'
import { repliesToSpeak, speakableSoFar, speaksNext, type SpeakReplies } from '@shared/speech'
import { agentName, useConnectors } from '../agents'
import type { CrewMember, RunView } from '@shared/runs'
import { NavIcon } from './icons'
import { Markdown } from './Markdown'
import { useTheme } from '../theme'
import { CrewAvatar } from './RobotAvatar'
import { Chip } from './ui'
import { HOLD_TO_TALK } from '@shared/voice'
import { DictationStatus, useDictation, useVoice } from '../voice/voice'
import { useTalk, type Talk } from '../voice/talk'

/** Follows a run: loads it, then applies its events and state changes as they arrive. */
export function useRun(runId: number | null): RunView | null {
  const [view, setView] = useState<RunView | null>(null)
  useEffect(() => {
    if (runId === null) {
      setView(null)
      return
    }
    let cancelled = false
    void window.eregion.getRun(runId).then((result) => !cancelled && setView(result))
    const unsubscribe = window.eregion.onEvent((event) => {
      if (event.type === 'run-event' && event.runId === runId) {
        setView((current) => (current ? { ...current, events: [...current.events, event.event] } : current))
      } else if (event.type === 'run-state' && event.runId === runId) {
        setView((current) => (current ? { ...current, state: event.state, queued: event.queued } : current))
      }
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [runId])
  return view
}

/** Seconds since a moment, ticking once a second while `on`. */
function useSeconds(since: number, on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [on])
  return Math.max(0, Math.floor((now - since) / 1000))
}

function duration(seconds: number): string {
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

type CallState = 'running' | 'ok' | 'failed' | 'unfinished'

function callState(call: ToolCall, live: boolean): CallState {
  if (call.result) return call.result.ok ? 'ok' : 'failed'
  return live ? 'running' : 'unfinished'
}

function Mark({ state }: { state: CallState }): ReactElement {
  if (state === 'running') return <span className="er-spinner er-spinner-xs" role="img" aria-label="Running" />
  if (state === 'ok') return <span className="er-call-mark ok" aria-label="Done">✓</span>
  if (state === 'failed') return <span className="er-call-mark failed" aria-label="Failed">✕</span>
  return <span className="er-call-mark" aria-label="Didn't finish">–</span>
}

/** One command or tool call under a step: what it ran, and its output on a click. */
function Call({ call, state }: { call: ToolCall; state: CallState }): ReactElement {
  const [open, setOpen] = useState(false)
  const output = call.result?.output.trim() ?? ''
  return (
    <div className="er-call">
      <button type="button" className="er-call-row" aria-expanded={output ? open : undefined} disabled={!output} onClick={() => setOpen(!open)}>
        <Mark state={state} />
        {call.title && <span className="er-call-title">{call.title}</span>}
        <span className="er-call-summary">{call.summary}</span>
        {state === 'unfinished' && <span className="er-call-note">didn't finish</span>}
        {output && <span className={`er-chevron${open ? ' open' : ''}`} aria-hidden>›</span>}
      </button>
      {open && output && <pre className="er-call-output">{output}</pre>}
    </div>
  )
}

/** Whether a click on a step was meant for something inside it (a link, a code block, or selecting text). */
function clickedInside(event: MouseEvent<HTMLElement>): boolean {
  if (window.getSelection()?.toString()) return true
  return Boolean((event.target as HTMLElement).closest('a, button, pre, code, input, textarea'))
}

/**
 * One step of the agent's work: what it said (as Markdown), with the commands it ran for it folded into the step
 * itself. Clicking the step opens its commands, each of which opens to its output. The dot says how the step's
 * commands went: running, done, or a failure.
 */
function Step({ text, tools, live }: { text: string | null; tools: ToolCall[]; live: (call: ToolCall) => boolean }): ReactElement {
  const [open, setOpen] = useState(false)
  const states = tools.map((call) => callState(call, live(call)))
  const running = tools.find((_, index) => states[index] === 'running')
  const failed = states.filter((state) => state === 'failed').length
  const unfinished = states.filter((state) => state === 'unfinished').length
  const [since, setSince] = useState(() => Date.now())
  useEffect(() => setSince(Date.now()), [running?.id])
  const seconds = useSeconds(since, Boolean(running))
  const hasTools = tools.length > 0
  const state = running ? 'running' : failed > 0 ? 'failed' : 'done'
  const toggle = (): void => setOpen((value) => !value)
  return (
    <div className={`er-turn${hasTools ? ' has-tools' : ''}${open ? ' open' : ''}`}>
      <div
        className="er-turn-head"
        // Clicking anywhere on the line works too; the dot is the control a keyboard or screen reader uses.
        onClick={(event) => hasTools && !clickedInside(event) && toggle()}
      >
        {/* The dot is the step's open and close control: it says how the commands went, and a ring shows it's open. */}
        {hasTools ? (
          <button
            type="button"
            className={`er-turn-dot ${state}${open ? ' open' : ''}`}
            aria-expanded={open}
            aria-label={open ? 'Hide what it ran' : 'Show what it ran'}
            title={`${describeTools(tools)}. Click to ${open ? 'hide' : 'show'} them.`}
            onClick={(event) => {
              event.stopPropagation()
              toggle()
            }}
          >
            {running && <span className="er-spinner er-spinner-xs" />}
          </button>
        ) : (
          <span className={`er-turn-dot ${state}`} aria-hidden />
        )}
        <div className="er-turn-body">{text ? <Markdown source={text} /> : <span className="er-turn-quiet">{stepTitle(tools)}</span>}</div>
        {hasTools && (
          <span className="er-turn-meta">
            {text && <span>{describeTools(tools)}</span>}
            {failed > 0 && <span className="failed">{failed} failed</span>}
            {unfinished > 0 && !running && <span>{unfinished} didn't finish</span>}
            {running && (
              <span className="er-turn-now" title={running.summary}>
                {running.title ?? running.summary} · {duration(seconds)}
              </span>
            )}
          </span>
        )}
      </div>
      {open && (
        <div className="er-turn-calls">
          {tools.map((call, index) => (
            <Call key={call.id || index} call={call} state={states[index]} />
          ))}
        </div>
      )}
    </div>
  )
}

/** What the agent did, step by step, with your messages and Eregion's notes in between. */
function renderBlocks(blocks: ConversationBlock[], live: (call: ToolCall) => boolean): ReactElement[] {
  return blocks.map((block) => {
    switch (block.kind) {
      case 'say':
        return <Step key={block.key} text={block.text} tools={block.tools} live={live} />
      case 'tools':
        return <Step key={block.key} text={null} tools={block.tools} live={live} />
      case 'user': {
        const tag = [block.dictated ? 'dictated' : null, block.delivery === 'queue' ? 'queued' : block.delivery === 'now' ? 'sent now' : null].filter(Boolean).join(' · ')
        return (
          <div key={block.key} className="er-msg-user">
            <div className="er-msg-user-text">{block.text}</div>
            {tag && <span className="er-msg-tag">{tag}</span>}
          </div>
        )
      }
      case 'error':
        return (
          <div key={block.key} className="er-msg-error">
            {block.text}
          </div>
        )
      default:
        return (
          <div key={block.key} className="er-msg-system">
            {block.text}
          </div>
        )
    }
  })
}

/** While the agent is thinking between calls: a spinner, and how long since it last showed anything. */
function Working({ name, lastAt }: { name: string; lastAt: number }): ReactElement {
  const seconds = useSeconds(lastAt, true)
  return (
    <div className="er-working">
      <span className="er-spinner er-spinner-xs" aria-hidden />
      <span>
        {name} is working{seconds >= 10 ? ` · last update ${duration(seconds)} ago` : ''}
      </span>
    </div>
  )
}

/** The nearest ancestor that scrolls: the screen's own scroll area, or null for the window. */
function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent
  }
  return null
}

/**
 * The conversation box's height: down to the bottom of the screen from where it sits, so the page doesn't grow as
 * the agent talks, and never under `min`. A box that starts too low for that fills the screen once you scroll to it.
 * Measured again when the window or what's above it changes size.
 */
function useFillHeight(ref: { current: HTMLElement | null }, min: number): number {
  const [height, setHeight] = useState(min)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const parent = scrollParent(element)
    const gap = 24
    const measure = (): void => {
      const area = parent ? parent.getBoundingClientRect() : { top: 0, height: window.innerHeight }
      const top = element.getBoundingClientRect().top - area.top + (parent ? parent.scrollTop : window.scrollY)
      const fits = area.height - top - gap
      setHeight(Math.round(fits >= min ? fits : Math.max(min, area.height - 2 * gap)))
    }
    measure()
    window.addEventListener('resize', measure)
    const observer = new ResizeObserver(measure)
    if (parent?.firstElementChild) observer.observe(parent.firstElementChild)
    // The scrolling area itself shrinks when the terminal panel opens under it.
    if (parent) observer.observe(parent)
    return () => {
      window.removeEventListener('resize', measure)
      observer.disconnect()
    }
  }, [ref, min])
  return height
}

/** Typing in a box (the message box, a comment), where F is a letter rather than a shortcut. */
function typingIn(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || Boolean(target.closest('.er-terminal')))
}

/**
 * F (or F11) fills the window with the conversation, under the window's own title bar, as the diff viewer's does;
 * F or Escape puts it back. Where a diff viewer shares the page (a review), F goes to whichever the pointer is over.
 */
function useFocusMode(box: { current: HTMLElement | null }): { focus: boolean; top: number; toggle: () => void } {
  const [focus, setFocus] = useState(false)
  const [top, setTop] = useState(0)
  const toggle = useCallback(() => {
    setTop(document.querySelector('.er-titlebar')?.getBoundingClientRect().bottom ?? 0)
    setFocus((value) => !value)
  }, [])
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey || typingIn(event.target)) return
      if (focus && event.key === 'Escape') {
        event.preventDefault()
        setFocus(false)
        return
      }
      if (event.key !== 'f' && event.key !== 'F' && event.key !== 'F11') return
      if (!focus && document.querySelector('.er-diffview') && !box.current?.matches(':hover')) return
      event.preventDefault()
      toggle()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [focus, toggle, box])
  return { focus, top, toggle }
}

/** What talk mode is doing, in words, under the conversation while it's on. */
function TalkStatus({ talk, name, working }: { talk: Talk; name: string; working: boolean }): ReactElement {
  const voice = useVoice()
  const meter = (
    <span className="er-dictation-meter" aria-hidden>
      <span style={{ width: `${Math.round(talk.level * 100)}%` }} />
    </span>
  )
  const speaking = voice.speaking && (talk.state === 'listening' || talk.state === 'paused')
  return (
    <div className="er-dictation er-talk" role="status" aria-live="polite">
      {talk.state === 'starting' ? (
        <>
          <span className="er-spinner" aria-hidden />
          <strong>Starting talk mode</strong>
        </>
      ) : talk.state === 'transcribing' ? (
        <>
          <span className="er-spinner" aria-hidden />
          <strong>Transcribing what you said</strong>
        </>
      ) : talk.state === 'hearing' ? (
        <>
          <span className="er-dictation-dot" aria-hidden />
          <strong>Hearing you</strong>
          {meter}
          <span className="er-dictation-hint">Pause to send it.</span>
        </>
      ) : speaking ? (
        <>
          <NavIcon name="speaker" />
          <strong>{name} is speaking</strong>
          <button type="button" className="er-btn er-btn-sm" onClick={voice.stopSpeaking}>
            Stop
          </button>
          <span className="er-dictation-hint">{talk.canInterrupt ? 'Or just start talking.' : "Talk mode listens again when it's done. To talk over it, wear headphones and say so in Settings › Voice."}</span>
        </>
      ) : (
        <>
          <span className="er-dictation-dot" aria-hidden />
          <strong>Listening</strong>
          {meter}
          <span className="er-dictation-hint">{working ? `${name} is working. Talk any time: what you say is sent when you pause.` : "Speak when you're ready. It's sent when you pause."}</span>
        </>
      )}
      <button type="button" className="er-btn er-btn-sm" style={{ marginLeft: 'auto' }} onClick={talk.stop}>
        End talk
      </button>
    </div>
  )
}

export interface SessionPanelProps {
  crew: CrewMember | undefined
  view: RunView | null
  stageLabel: string
  path?: string
  placeholder?: ReactNode
  /** The box fills the screen below where it sits, but is never shorter than this. */
  minHeight?: number
  /** Events from earlier runs of the same conversation (a Forge chat that was resumed). */
  history?: AgentEvent[]
  /** Takes over sending, so the composer stays open between runs (the Forge starts one on demand). */
  onSend?: (text: string, dictated: boolean) => Promise<void>
  /** The message box's hint while onSend is waiting for a message. */
  sendHint?: string
  /** Skills you've allowed, offered by the / button. */
  skills?: string[]
  /** Pinned under the conversation, above the steps and the message box: the planner's question cards. */
  footer?: ReactNode
  /** Pinned under the conversation, just above the message box, so it stays in view as the agent works: its steps. */
  dock?: ReactNode
  /** Puts this text in the message box and the cursor after it (Discuss this on a question card). `at` makes each request new. */
  prefill?: { text: string; at: number }
  /** When replies are read aloud here, in place of Settings › Voice (a walkthrough's guide: whenever you sent it something). */
  speakReplies?: SpeakReplies
}

export function SessionPanel({ crew, view, stageLabel, path, placeholder, minHeight = 480, history, onSend, sendHint, skills, footer, dock, prefill, speakReplies }: SessionPanelProps): ReactElement {
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [picking, setPicking] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLElement>(null)
  const height = useFillHeight(box, minHeight)
  const focusMode = useFocusMode(box)
  // Whether you're at the end of the conversation: new messages keep you there, but don't pull you down from
  // something you scrolled up to read.
  const atEnd = useRef(true)
  const [behind, setBehind] = useState(false)
  const live = view?.state === 'running' || view?.state === 'waiting'
  const name = crew?.name ?? 'Agent'
  const events = [...(history ?? []), ...(view?.events ?? [])]
  const historyLength = history?.length ?? 0
  const running = view?.state === 'running'
  // Only the current run's calls can still be running; an earlier run's call without a result didn't finish.
  const liveCall = (call: ToolCall): boolean => running && call.index >= historyLength
  const blocks = conversationBlocks(events)
  const lastGroup = blocks.at(-1)
  const callRunning = Boolean(lastGroup && (lastGroup.kind === 'say' || lastGroup.kind === 'tools') && lastGroup.tools.some((call) => !call.result && liveCall(call)))
  const [lastAt, setLastAt] = useState(() => Date.now())

  const toEnd = useCallback((smooth = false) => {
    body.current?.scrollTo({ top: body.current.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    atEnd.current = true
    setBehind(false)
  }, [])

  useEffect(() => {
    setLastAt(Date.now())
    if (atEnd.current) toEnd()
    else setBehind(true)
  }, [events.length, toEnd])

  // The conversation's room changes as the pinned parts come and go (a question card, the full list of steps).
  useEffect(() => {
    const element = body.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      if (atEnd.current) element.scrollTop = element.scrollHeight
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const onScroll = (): void => {
    const element = body.current
    if (!element) return
    atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40
    if (atEnd.current) setBehind(false)
  }

  const [dictated, setDictated] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!prefill) return
    setDraft(prefill.text)
    const box = input.current
    if (!box) return
    box.focus()
    box.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    requestAnimationFrame(() => box.setSelectionRange(prefill.text.length, prefill.text.length))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill?.at])
  // Set when dictation adds words, so the message box grows to show them once they're in.
  const fitAfterDictation = useRef(false)
  const voice = useVoice()
  const connectors = useConnectors()

  // Talk mode: the mic stays open and what you say is sent when you pause. Its replies are always read, whatever
  // Settings says and even with replies aloud switched off in the sidebar: that's the point of it.
  const talk = useTalk((text) => void send('now', text, true))
  const talking = talk.state !== 'off'
  const chosen = speakReplies ?? voice.settings.speakReplies
  const mode: SpeakReplies = talking && chosen === 'off' ? 'dictated' : chosen
  const say = (text: string): void => voice.speak(text, talking)
  useEffect(() => {
    void window.eregion.setTalking(talking)
  }, [talking])
  useEffect(() => () => void window.eregion.setTalking(false), [])
  // The Qwen voice takes about 20 seconds to load, so it starts loading when a conversation it'll read opens.
  const { warm } = voice
  const reads = voice.qwenReads && (voice.settings.speakReplies !== 'off' && !voice.settings.speechMuted)
  useEffect(() => {
    if (reads) warm()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reads])

  // Replies are read aloud as they arrive: never the ones already there when the conversation opened, or that
  // came with a run when it loaded. Counted within the run, as an earlier run's history can load later. Claude Code
  // sends a reply as it writes it, so it's read a sentence at a time as each is finished; once the whole reply is
  // in, whatever wasn't read yet is.
  const runId = view?.run.id ?? null
  const runEvents = view?.events.length ?? 0
  const spokenFrom = useRef<{ run: number | null; at: number } | null>(null)
  // The reply being written: what's come so far, how much of it has been read, whether it's being read at all, and
  // when it began (one you stopped part way stays quiet for the rest).
  const streamed = useRef({ draft: '', spoken: 0, reading: false, began: 0 })
  const latest = useRef({ events, mode, say, stoppedAt: voice.stoppedAt })
  latest.current = { events, mode, say, stoppedAt: voice.stoppedAt }
  useEffect(() => {
    if (runId === null) return
    streamed.current = { draft: '', spoken: 0, reading: false, began: 0 }
    return window.eregion.onEvent((event) => {
      if (event.type !== 'run-delta' || event.runId !== runId) return
      const reply = streamed.current
      if (event.start) {
        streamed.current = { draft: '', spoken: 0, reading: speaksNext(latest.current.events, latest.current.mode), began: Date.now() }
        return
      }
      reply.draft += event.text
      if (!reply.reading || latest.current.stoppedAt() >= reply.began) return
      const upTo = speakableSoFar(reply.draft)
      if (upTo <= reply.spoken) return
      latest.current.say(reply.draft.slice(reply.spoken, upTo))
      reply.spoken = upTo
    })
  }, [runId])
  const narrated = useRef(0)
  useEffect(() => {
    const mark = spokenFrom.current
    spokenFrom.current = { run: runId, at: runEvents }
    if (!mark || mark.run !== runId || runEvents <= mark.at) return
    const from = historyLength + mark.at
    for (const reply of repliesToSpeak(events, from, mode)) {
      const sofar = streamed.current
      const streamedHere = sofar.began > 0 && reply.startsWith(sofar.draft.slice(0, sofar.spoken))
      streamed.current = { draft: '', spoken: 0, reading: false, began: 0 }
      // You stopped this reply while it was being written: the rest of it stays quiet.
      if (streamedHere && voice.stoppedAt() >= sofar.began) continue
      const rest = reply.slice(streamedHere ? sofar.spoken : 0)
      if (rest.trim()) say(rest)
    }
    // Talk mode can say what the agent is doing while it works, so a long wait isn't silence: the title Claude
    // Code gives a command, at most every 10 seconds, and never over a reply.
    if (talking && voice.settings.talkNarrate && !voice.speaking && Date.now() - narrated.current > 10_000) {
      const titled = events.slice(from).findLast((event) => event.kind === 'tool' && event.title)
      if (titled?.kind === 'tool' && titled.title) {
        narrated.current = Date.now()
        say(titled.title)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runEvents, runId])
  const { stopSpeaking } = voice
  useEffect(() => stopSpeaking, [stopSpeaking])
  const theme = useTheme()

  const send = async (delivery: 'now' | 'queue', text = draft.trim(), byVoice = dictated): Promise<void> => {
    if (!text || (!view && !onSend)) return
    voice.stopSpeaking()
    setSending(true)
    try {
      if (onSend) await onSend(text, byVoice)
      else if (view) await window.eregion.sendToRun(view.run.id, text, delivery, byVoice)
      setDraft('')
      setDictated(false)
      // Back to one line, however tall dictation or a drag made it.
      if (input.current) input.current.style.height = ''
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(caught))
    } finally {
      setSending(false)
    }
  }

  const dictation = useDictation((text, viaShortcut) => {
    const next = draft.trim() ? `${draft.trimEnd()} ${text}` : text
    if (viaShortcut && voice.settings.sendOnRelease) {
      void send('now', next, true)
    } else {
      fitAfterDictation.current = true
      setDraft(next)
      setDictated(true)
    }
  })

  useEffect(() => {
    const box = input.current
    if (!fitAfterDictation.current || !box) return
    fitAfterDictation.current = false
    // Grow to fit the words (up to half the window, past that it scrolls); never shrink a box you dragged taller.
    const borders = box.offsetHeight - box.clientHeight
    box.style.height = `${Math.max(box.offsetHeight, Math.min(box.scrollHeight + borders, window.innerHeight / 2))}px`
  }, [draft])

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === ' ' && event.ctrlKey) {
      // Hold Ctrl+Space to talk.
      event.preventDefault()
      if (!event.repeat && voice.usable) void dictation.start(true)
      return
    }
    if (event.key === 'Escape' && voice.speaking) {
      event.preventDefault()
      voice.stopSpeaking()
      return
    }
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void send(event.shiftKey ? 'queue' : 'now')
    }
  }

  const onKeyUp = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.key === ' ' || event.key === 'Control') && dictation.state === 'listening') void dictation.stop()
  }

  const waiting = view?.state === 'waiting'
  const canType = onSend ? !sending : live
  // A run that ends can't be talked to any more: talk mode ends with it.
  const { stop: stopTalk } = talk
  useEffect(() => {
    if (!onSend && !live) stopTalk()
  }, [onSend, live, stopTalk])
  const hint = onSend
    ? view?.state === 'running'
      ? `${name} is answering. Enter sends a follow-up.`
      : (sendHint ?? `Ask ${name} anything. Enter sends.`)
    : !view
      ? `Nothing running for ${name} yet`
      : !live
        ? 'This run has ended'
        : waiting
          ? `${name} is waiting for you. Enter sends.`
          : view.takesMessagesMidRun
            ? 'Enter sends now · Shift+Enter queues for after this step'
            : `Messages wait until ${name}'s current run ends`

  return (
    <>
    {focusMode.focus && <div className="er-chat-focus-backdrop" style={{ top: focusMode.top }} aria-hidden />}
    <section
      ref={box}
      className={`er-chat${focusMode.focus ? ' er-chat-focus' : ''}`}
      aria-label={focusMode.focus ? `${name}'s session, in focus` : `${name}'s session`}
      style={focusMode.focus ? { top: focusMode.top + 12 } : { width: '100%', height }}
    >
      <div className="er-chat-head">
        <CrewAvatar member={crew} size={26} onDark={theme === 'dark'} />
        <span className="er-chat-name">{name}</span>
        <span className="er-chat-dim">{[crew ? agentName(connectors, crew.adapter) : null, view?.run.model ?? crew?.model].filter(Boolean).join(' · ')}</span>
        <Chip tone="info">{stageLabel}</Chip>
        {path && <span className="er-chat-path">{path}</span>}
        <button
          type="button"
          className={`er-btn er-btn-sm${focusMode.focus ? ' er-btn-primary' : ' er-btn-ghost'}`}
          style={{ marginLeft: path ? 0 : 'auto' }}
          aria-pressed={focusMode.focus}
          onClick={focusMode.toggle}
          title={focusMode.focus ? 'Back to the page (F or Escape)' : 'Fill the window with the conversation (F)'}
        >
          {focusMode.focus ? 'Exit focus' : 'Focus'}
        </button>
      </div>
      <div className="er-chat-scroll">
        <div ref={body} className="er-chat-body" onScroll={onScroll}>
          {events.length > 0 ? renderBlocks(blocks, liveCall) : placeholder}
          {running && !callRunning && <Working name={name} lastAt={lastAt} />}
        </div>
        {behind && (
          <button type="button" className="er-btn er-btn-sm er-chat-latest" onClick={() => toEnd(true)}>
            ↓ Jump to latest
          </button>
        )}
      </div>
      {footer && <div className="er-chat-pinned">{footer}</div>}
      {dock && <div className="er-chat-dock">{dock}</div>}
      <DictationStatus dictation={dictation} finishHint={`Click the mic, or let go of ${HOLD_TO_TALK}, to finish`} />
      {talking && <TalkStatus talk={talk} name={name} working={running} />}
      {talk.error && <div className="error-text" style={{ padding: '6px 16px', background: 'var(--chat-bg)' }}>Talk mode: {talk.error}</div>}
      {voice.speaking && dictation.state === 'idle' && !talking && (
        <div className="er-dictation" role="status" aria-live="polite">
          <NavIcon name="speaker" />
          <strong>Reading the reply aloud</strong>
          <button type="button" className="er-btn er-btn-sm" onClick={voice.stopSpeaking}>
            Stop
          </button>
          <span className="er-dictation-hint">Or press Esc in the message box, or start talking.</span>
        </div>
      )}
      <div className="er-chat-foot">
        {voice.settings.engine === 'whisper' && (
          <button
            type="button"
            className="er-mic"
            aria-label={dictation.state === 'listening' ? 'Stop dictating' : 'Dictate'}
            aria-pressed={dictation.state === 'listening'}
            aria-busy={dictation.state === 'transcribing'}
            disabled={!canType || !voice.usable || dictation.state === 'transcribing'}
            title={dictation.state === 'transcribing' ? 'Transcribing…' : voice.usable ? `Click to dictate, or hold ${HOLD_TO_TALK} in the message box` : voice.modelState === 'checking' ? 'Getting dictation ready…' : 'Download a Whisper model in Settings › Voice to dictate'}
            onClick={() => void (dictation.state === 'listening' ? dictation.stop() : dictation.start())}
            style={dictation.state === 'listening' ? { boxShadow: `0 0 0 ${2 + Math.round(dictation.level * 6)}px var(--aqua-400)` } : undefined}
          >
            {dictation.state === 'transcribing' ? <span className="er-spinner" aria-hidden /> : <NavIcon name="mic" />}
          </button>
        )}
        {voice.settings.engine === 'whisper' && (
          <button
            type="button"
            className="er-mic er-talk-btn"
            aria-label={talking ? 'End talk mode' : 'Talk mode'}
            aria-pressed={talking}
            disabled={!talking && (!canType || !voice.usable || dictation.state !== 'idle')}
            title={talking ? 'End talk mode' : voice.usable ? `Talk mode: talk with ${name} hands-free. What you say is sent when you pause, and replies are read aloud.` : 'Download a Whisper model in Settings › Voice to talk'}
            onClick={() => (talking ? talk.stop() : void talk.start())}
          >
            <NavIcon name="talk" />
          </button>
        )}
        {skills && skills.length > 0 && (
          <span style={{ position: 'relative' }}>
            <button type="button" className="er-btn er-btn-sm" aria-label="Use a skill" aria-expanded={picking} onClick={() => setPicking(!picking)} disabled={!canType}>
              /
            </button>
            {picking && (
              <span role="menu" style={{ position: 'absolute', bottom: '120%', left: 0, zIndex: 5, display: 'flex', flexDirection: 'column', minWidth: 220, maxHeight: 260, overflowY: 'auto', background: 'var(--chat-bg)', border: '1px solid var(--chat-border)', borderRadius: 8, padding: 4, boxShadow: '0 8px 24px rgba(5, 46, 69, 0.2)' }}>
                {skills.map((skill) => (
                  <button
                    key={skill}
                    type="button"
                    role="menuitem"
                    className="mono"
                    style={{ textAlign: 'left', background: 'none', border: 'none', color: 'var(--chat-text)', padding: '6px 8px', cursor: 'pointer', fontSize: 13 }}
                    onClick={() => {
                      setDraft(`/${skill} ${draft.replace(/^\/\S+\s*/, '')}`)
                      setPicking(false)
                    }}
                  >
                    /{skill}
                  </button>
                ))}
              </span>
            )}
          </span>
        )}
        <textarea
          ref={input}
          aria-label={`Message ${name}`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKey}
          onKeyUp={onKeyUp}
          disabled={!canType}
          rows={1}
          placeholder={dictation.state === 'idle' ? hint : ''}
          className="er-chat-input"
        />
        {!onSend && live && view?.takesMessagesMidRun && !waiting && (
          <button type="button" className="er-btn er-btn-sm" onClick={() => void send('queue')} disabled={!draft.trim()}>
            Queue
          </button>
        )}
        <button type="button" className="er-btn er-btn-primary er-btn-sm" onClick={() => void send(waiting || view?.takesMessagesMidRun ? 'now' : 'queue')} disabled={!canType || !draft.trim()}>
          Send
        </button>
        {(view?.queued ?? 0) > 0 && (
          <span className="er-chat-dim">
            Queued for {name}: {view?.queued}
          </span>
        )}
      </div>
      {(error || dictation.error) && (
        <div className="error-text" style={{ padding: '6px 16px', background: 'var(--chat-bg)' }}>
          {error ?? dictation.error}
        </div>
      )}
    </section>
    </>
  )
}
