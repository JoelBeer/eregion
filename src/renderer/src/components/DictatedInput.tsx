import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { HOLD_TO_TALK } from '@shared/voice'
import { errorMessage } from '../hooks'
import { DictationStatus, useDictation, useVoice } from '../voice/voice'
import { NavIcon } from './icons'

/**
 * A small box for saying something in your own words, typed or dictated: a label, the mic, the text, Send and
 * Cancel. Used where an answer belongs beside what it answers rather than in the message box at the bottom.
 * Ctrl+Enter sends, Escape cancels, and holding Ctrl+Space dictates, as in the conversation.
 */
export function DictatedInput({
  id,
  label,
  placeholder = 'Say it in your own words. Type it, or use the mic.',
  sendLabel,
  hint,
  onSend,
  onCancel
}: {
  id: string
  label: string
  placeholder?: string
  sendLabel: string
  hint?: ReactNode
  onSend: (text: string, dictated: boolean) => Promise<void>
  onCancel: () => void
}): ReactElement {
  const [draft, setDraft] = useState('')
  const [dictated, setDictated] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const voice = useVoice()
  const box = useRef<HTMLTextAreaElement>(null)
  const dictation = useDictation((text) => {
    setDraft((current) => (current.trim() ? `${current.trimEnd()} ${text}` : text))
    setDictated(true)
  })
  useEffect(() => box.current?.focus(), [])

  const send = async (): Promise<void> => {
    const text = draft.trim()
    if (!text) return
    setSending(true)
    setError(null)
    try {
      await onSend(text, dictated)
    } catch (caught) {
      setError(errorMessage(caught))
      setSending(false)
    }
  }

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === ' ' && event.ctrlKey) {
      event.preventDefault()
      if (!event.repeat && voice.usable) void dictation.start(true)
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      void send()
    } else if (event.key === 'Escape') onCancel()
  }

  const listening = dictation.state === 'listening'
  const transcribing = dictation.state === 'transcribing'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <DictationStatus dictation={dictation} finishHint={`Click the mic, or let go of ${HOLD_TO_TALK}, to finish`} />
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        {voice.settings.engine === 'whisper' && (
          <button
            type="button"
            className="er-mic er-mic-plain"
            aria-label={listening ? 'Stop dictating' : 'Dictate'}
            aria-pressed={listening}
            aria-busy={transcribing}
            disabled={sending || !voice.usable || transcribing}
            title={transcribing ? 'Transcribing…' : voice.usable ? `Click to dictate, or hold ${HOLD_TO_TALK} in the box` : voice.modelState === 'checking' ? 'Getting dictation ready…' : 'Download a Whisper model in Settings › Voice to dictate'}
            onClick={() => void (listening ? dictation.stop() : dictation.start())}
            style={listening ? { boxShadow: `0 0 0 ${2 + Math.round(dictation.level * 6)}px var(--aqua-400)` } : undefined}
          >
            {transcribing ? <span className="er-spinner" aria-hidden /> : <NavIcon name="mic" />}
          </button>
        )}
        <textarea
          id={id}
          ref={box}
          className="textarea"
          rows={3}
          style={{ flex: 1 }}
          placeholder={placeholder}
          value={draft}
          disabled={sending}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKey}
          onKeyUp={(event) => {
            if ((event.key === ' ' || event.key === 'Control') && listening) void dictation.stop()
          }}
        />
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="er-btn er-btn-primary" onClick={() => void send()} disabled={!draft.trim() || sending || dictation.state !== 'idle'}>
          {sending ? 'Sending…' : sendLabel}
        </button>
        <button type="button" className="er-btn er-btn-ghost" onClick={onCancel} disabled={sending}>
          Cancel
        </button>
        {hint && (
          <span className="muted" style={{ fontSize: 13 }}>
            {hint}
          </span>
        )}
      </div>
      {(error || dictation.error) && <span className="error-text">{error ?? dictation.error}</span>}
    </div>
  )
}
