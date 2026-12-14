import { useEffect, useState, type ReactElement } from 'react'
import { SPEAK_REPLIES, SPEECH_RATES, TALK_PAUSES, voiceLabel, voicesFor, type SpeakReplies } from '@shared/speech'
import { QWEN_DOWNLOAD, QWEN_VOICES, qwenVoiceLabel } from '@shared/qwenVoice'
import { HOLD_TO_TALK, LANGUAGES, WHISPER_SIZES, whisperDownload, type WhisperSize } from '@shared/voice'
import { StatusPill, Switch } from '../../components/ui'
import { DictationStatus, useDictation, useVoice } from '../../voice/voice'

function useMicrophones(): { devices: MediaDeviceInfo[]; refresh: () => void } {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const refresh = (): void => {
    void navigator.mediaDevices
      ?.enumerateDevices()
      .then((all) => setDevices(all.filter((device) => device.kind === 'audioinput')))
      .catch(() => setDevices([]))
  }
  useEffect(refresh, [])
  return { devices, refresh }
}

function TryIt({ onHeard }: { onHeard: () => void }): ReactElement {
  const voice = useVoice()
  const [heard, setHeard] = useState('')
  const dictation = useDictation((text) => setHeard(text))
  const listening = dictation.state === 'listening'
  return (
    <section className="panel" aria-label="Try it">
      <h2 style={{ fontSize: 16 }}>Try it</h2>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <button
          type="button"
          className={`er-btn${listening ? ' er-btn-primary' : ''}`}
          disabled={!voice.usable || dictation.state === 'transcribing'}
          onClick={() => {
            if (listening) void dictation.stop().then(onHeard)
            else void dictation.start()
          }}
        >
          {listening ? 'Stop' : dictation.state === 'transcribing' ? 'Transcribing…' : 'Start talking'}
        </button>
      </div>
      <DictationStatus dictation={dictation} finishHint="Say a sentence, then press Stop." />
      {!voice.usable && <span className="muted">Download a model above first.</span>}
      {heard && (
        <div style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--surface-25, #F7F8FB)' }}>
          <span className="muted" style={{ fontSize: 12 }}>
            Heard
          </span>
          <div>{heard}</div>
        </div>
      )}
      {dictation.error && <span className="error-text">{dictation.error === 'No microphone found' ? 'No microphone found. In WSL, the microphone reaches the app through WSLg; check Windows › Privacy › Microphone allows desktop apps.' : dictation.error}</span>}
    </section>
  )
}

/** Dictation: local Whisper (nothing leaves this machine) or the operating system's own. */
export function VoiceSettings(): ReactElement {
  const voice = useVoice()
  const { settings } = voice
  const { devices, refresh } = useMicrophones()
  const set = (patch: Partial<typeof settings>): void => voice.setSettings({ ...settings, ...patch })
  const named = devices.some((device) => device.label)
  // A model downloaded for the processor, on a machine whose graphics chip could run it.
  const quicker = voice.modelState === 'ready' && voice.running === 'q8' && voice.precision !== null && voice.precision !== 'q8' && !voice.gpuFailed
  const runsAs = voice.running ?? voice.precision
  const where =
    voice.modelState === 'checking' || !voice.precision
      ? null
      : runsAs !== 'q8'
        ? 'Runs on the graphics chip.'
        : voice.gpuFailed
          ? "Runs on the processor: the graphics chip couldn't run it."
          : voice.precision === 'q8'
            ? 'Runs on the processor: no graphics chip it can use was found.'
            : quicker
              ? 'Runs on the processor. The graphics chip version transcribes about four times faster, and you can keep dictating while it downloads.'
              : 'Runs on the processor.'
  const state = {
    checking: { status: 'neutral' as const, label: 'Checking…' },
    missing: { status: 'neutral' as const, label: 'Not downloaded' },
    downloading: { status: 'running' as const, label: `Downloading ${Math.round(voice.progress * 100)}%` },
    loading: { status: 'running' as const, label: 'Loading…' },
    ready: { status: 'passed' as const, label: 'Ready' },
    error: { status: 'failed' as const, label: 'Failed' }
  }[voice.modelState]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 820 }}>
      <section className="panel" aria-label="Engine">
        <h2 style={{ fontSize: 18 }}>Voice</h2>
        <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
          <input type="radio" name="engine" checked={settings.engine === 'whisper'} onChange={() => set({ engine: 'whisper' })} />
          <span>
            <strong>Whisper on this machine</strong>
            <span className="muted" style={{ display: 'block', fontSize: 13 }}>
              Works offline once downloaded; your voice never leaves your computer. A mic button appears in every message box.
            </span>
          </span>
        </label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
          <input type="radio" name="engine" checked={settings.engine === 'system'} onChange={() => set({ engine: 'system' })} />
          <span>
            <strong>Your system's dictation</strong>
            <span className="muted" style={{ display: 'block', fontSize: 13 }}>
              Nothing to download, and the mic button is hidden. On Windows press Win+H in a message box; on macOS, press the dictation key.
            </span>
          </span>
        </label>
      </section>

      {settings.engine === 'whisper' && (
        <>
          <section className="panel" aria-label="Whisper model">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h2 style={{ fontSize: 16 }}>Model</h2>
              <StatusPill status={state.status}>{state.label}</StatusPill>
              <span className="mono muted" style={{ fontSize: 12 }}>
                {voice.model}
              </span>
            </div>
            {(Object.keys(WHISPER_SIZES) as WhisperSize[]).map((size) => (
              <label key={size} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input type="radio" name="size" checked={settings.size === size} onChange={() => set({ size })} />
                {WHISPER_SIZES[size].label}
                <span className="muted" style={{ fontSize: 13 }}>
                  {whisperDownload(size, voice.precision ?? 'q8')}
                </span>
              </label>
            ))}
            {voice.modelState === 'downloading' && (
              <div style={{ height: 8, borderRadius: 4, background: 'var(--divider-100)' }}>
                <div style={{ width: `${Math.round(voice.progress * 100)}%`, height: 8, borderRadius: 4, background: 'var(--primary-600)' }} />
              </div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              {(voice.modelState === 'missing' || voice.modelState === 'error') && (
                <button type="button" className="er-btn er-btn-primary" onClick={voice.download}>
                  Download {voice.downloadSize.replace('about ', '')}
                </button>
              )}
              {quicker && (
                <button type="button" className="er-btn er-btn-primary" onClick={voice.download}>
                  Download the graphics chip version ({voice.downloadSize.replace('about ', '')})
                </button>
              )}
              {voice.modelState === 'ready' && (
                <button type="button" className="er-btn" onClick={() => void voice.remove()}>
                  Remove
                </button>
              )}
            </div>
            {where && <span style={{ fontSize: 13 }}>{where}</span>}
            <span className="muted" style={{ fontSize: 13 }}>
              Downloads once from Hugging Face and stays in Eregion's app data. English uses the English-only model, which is more accurate for English.
            </span>
            {voice.error && <span className="error-text">{voice.error}</span>}
          </section>

          <section className="panel" aria-label="Voice options">
            <div style={{ display: 'grid', gridTemplateColumns: '170px minmax(0, 320px)', gap: '10px 12px', alignItems: 'center' }}>
              <label className="muted" htmlFor="voice-language">
                Language
              </label>
              <select id="voice-language" className="select" value={settings.language} onChange={(event) => set({ language: event.target.value })}>
                {LANGUAGES.map((language) => (
                  <option key={language.code} value={language.code}>
                    {language.label}
                  </option>
                ))}
              </select>
              <label className="muted" htmlFor="voice-mic">
                Microphone
              </label>
              <select id="voice-mic" className="select" value={settings.microphoneId ?? ''} onChange={(event) => set({ microphoneId: event.target.value || null })} onFocus={refresh}>
                <option value="">System default</option>
                {devices
                  .filter((device) => device.deviceId && device.deviceId !== 'default')
                  .map((device, index) => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.label || `Microphone ${index + 1}`}
                    </option>
                  ))}
              </select>
              <span className="muted">Hold to talk</span>
              <span>
                <kbd className="mono">{HOLD_TO_TALK}</kbd> <span className="muted">in any message box</span>
              </span>
            </div>
            {!named && devices.length > 0 && <span className="muted" style={{ fontSize: 13 }}>Microphone names show once you've allowed the microphone with Try it.</span>}
            <Switch label="Send as soon as I let go (otherwise the words wait in the box to be checked)" checked={settings.sendOnRelease} onChange={(sendOnRelease) => set({ sendOnRelease })} />
          </section>

          <TryIt onHeard={refresh} />
        </>
      )}

      <SpokenReplies />
      <QwenVoicePanel />
      {settings.engine === 'whisper' && <TalkModeSettings />}
    </div>
  )
}

const SAMPLE = 'I found why the login test fails: the session expires before the redirect. Shall I fix it and open a pull request?'

/** Agents' replies read aloud: when, and in which voice (the system's own, or the Qwen voice). */
function SpokenReplies(): ReactElement {
  const voice = useVoice()
  const { settings } = voice
  const set = (patch: Partial<typeof settings>): void => voice.setSettings({ ...settings, ...patch })
  const options = voicesFor(voice.voices, settings.language)
  const onMac = navigator.platform.toLowerCase().startsWith('mac')
  const qwenInstalled = voice.qwen?.state === 'installed'
  const qwen = settings.speechEngine === 'qwen' && qwenInstalled
  // The model's own list once it's loaded (in lower case), in the order Settings lists them: English first.
  const known = QWEN_VOICES.map((option) => option.id.toLowerCase())
  const rank = (id: string): number => (known.includes(id.toLowerCase()) ? known.indexOf(id.toLowerCase()) : known.length)
  const qwenVoices = (voice.qwen?.state === 'installed' && voice.qwen.voices.length > 0 ? voice.qwen.voices : QWEN_VOICES.map((option) => option.id)).slice().sort((a, b) => rank(a) - rank(b))
  const qwenVoice = qwenVoices.find((id) => id.toLowerCase() === settings.qwenVoice.toLowerCase()) ?? settings.qwenVoice
  return (
    <section className="panel" aria-label="Replies read aloud">
      <h2 style={{ fontSize: 16 }}>Replies read aloud</h2>
      <div style={{ display: 'grid', gridTemplateColumns: '170px minmax(0, 320px)', gap: '10px 12px', alignItems: 'center' }}>
        <label className="muted" htmlFor="voice-speak">
          Read replies
        </label>
        <select id="voice-speak" className="select" value={settings.speakReplies} onChange={(event) => set({ speakReplies: event.target.value as SpeakReplies })}>
          {SPEAK_REPLIES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <label className="muted" htmlFor="voice-engine">
          Read in
        </label>
        <select id="voice-engine" className="select" value={qwen ? 'qwen' : 'system'} onChange={(event) => set({ speechEngine: event.target.value as 'system' | 'qwen' })}>
          <option value="system">{onMac ? "Your Mac's voices" : "Your system's voices"}</option>
          <option value="qwen" disabled={!qwenInstalled}>
            The Qwen voice{qwenInstalled ? '' : ': install it below'}
          </option>
        </select>
        <label className="muted" htmlFor="voice-voice">
          Voice
        </label>
        {qwen ? (
          <select id="voice-voice" className="select" value={qwenVoice} onChange={(event) => set({ qwenVoice: event.target.value })}>
            {qwenVoices.map((id) => (
              <option key={id} value={id}>
                {qwenVoiceLabel(id)}
              </option>
            ))}
          </select>
        ) : (
          <select id="voice-voice" className="select" value={settings.speechVoice ?? ''} onChange={(event) => set({ speechVoice: event.target.value || null })}>
            <option value="">Best available{voice.speechVoice && !settings.speechVoice ? `: ${voiceLabel(voice.speechVoice)}` : ''}</option>
            {options.map((option) => (
              <option key={option.voiceURI} value={option.voiceURI}>
                {voiceLabel(option)}
              </option>
            ))}
          </select>
        )}
        {!qwen && (
          <>
            <label className="muted" htmlFor="voice-rate">
              Speed
            </label>
            <select id="voice-rate" className="select" value={settings.speechRate} onChange={(event) => set({ speechRate: Number(event.target.value) })}>
              {SPEECH_RATES.map((rate) => (
                <option key={rate.value} value={rate.value}>
                  {rate.label}
                </option>
              ))}
            </select>
          </>
        )}
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <button type="button" className="er-btn" disabled={!qwen && !voice.speechVoice} onClick={() => (voice.speaking ? voice.stopSpeaking() : voice.speak(SAMPLE, true))}>
          {voice.speaking ? 'Stop' : 'Hear it'}
        </button>
        {qwen && voice.qwen?.state === 'installed' && voice.qwen.running === 'starting' && <span className="muted" style={{ fontSize: 13 }}>Loading the Qwen voice: about 20 seconds, then it stays loaded.</span>}
      </div>
      <span className="muted" style={{ fontSize: 13 }}>
        {
          {
            dictated: 'A reply is read when the message it answers was dictated. ',
            sent: 'A reply is read when it answers a message you sent, typed or dictated; an agent working on its own, such as a stage, stays quiet until you write to it. ',
            always: 'Every reply in the conversation you have open is read, including a stage describing its work. ',
            off: 'Replies are read only in talk mode. '
          }[settings.speakReplies]
        }
        Only the prose is read; code and tables stay on screen. Claude Code's replies are read a sentence at a time as they're written. Start talking, or press Esc in the message box, to stop one.{' '}
        {qwen
          ? 'The Qwen voice runs on this Mac and plays through Eregion.'
          : onMac
            ? 'For a more natural Mac voice, download a Premium voice in System Settings › Accessibility › Spoken Content › System voice › Manage Voices, then restart Eregion.'
            : ''}
      </span>
      {settings.speechMuted && (
        <span style={{ fontSize: 13 }}>
          Switched off for now from the sidebar.{' '}
          <button type="button" className="er-btn er-btn-sm" onClick={() => voice.setMuted(false)}>
            Switch back on
          </button>
        </span>
      )}
      {!qwen && options.length === 0 && <span className="error-text">There's no system voice for this language.</span>}
    </section>
  )
}

/** Installs and removes the Qwen voice, with each step of the install as it happens. */
function QwenVoicePanel(): ReactElement | null {
  const voice = useVoice()
  const status = voice.qwen
  if (!status) return null
  const pill: { status: 'passed' | 'settingUp' | 'idle' | 'failed'; label: string } =
    status.state === 'installed'
      ? { status: 'passed', label: status.running === 'ready' ? 'Installed · loaded' : status.running === 'starting' ? 'Installed · loading' : 'Installed' }
      : status.state === 'installing'
        ? { status: 'settingUp', label: 'Installing' }
        : status.state === 'failed'
          ? { status: 'failed', label: "Didn't install" }
          : { status: 'idle', label: status.state === 'unsupported' ? 'Not available' : 'Not installed' }
  return (
    <section className="panel" aria-label="Qwen voice">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: 16 }}>Qwen voice</h2>
        <StatusPill status={pill.status}>{pill.label}</StatusPill>
      </div>
      <span className="muted" style={{ fontSize: 13 }}>
        A more natural voice for replies: Alibaba's Qwen3-TTS, running on this Mac's chip through mlx-audio. It installs a Python of its own in Eregion's app data, so nothing else on your Mac changes, and Remove takes all of it. Only the words to read go to it, and nothing leaves your Mac once it's installed. It uses 2 to 3 GB of memory while loaded, and unloads after 15 minutes without speaking.
      </span>
      {status.state === 'unsupported' && <span style={{ fontSize: 13 }}>{status.reason}</span>}
      {status.state === 'installing' && (
        <>
          <span style={{ fontSize: 13 }}>
            {status.step}
            {status.progress !== null ? ` · ${Math.round(status.progress * 100)}%` : '…'}
          </span>
          <div style={{ height: 8, borderRadius: 4, background: 'var(--divider-100)' }}>
            {status.progress !== null ? <div style={{ width: `${Math.round(status.progress * 100)}%`, height: 8, borderRadius: 4, background: 'var(--primary-600)' }} /> : <div className="er-progress-busy" />}
          </div>
        </>
      )}
      {status.state === 'failed' && <span className="error-text">{status.error}</span>}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        {(status.state === 'missing' || status.state === 'failed') && (
          <button type="button" className="er-btn er-btn-primary" onClick={() => void window.eregion.installQwenVoice()}>
            {status.state === 'failed' ? 'Try again' : `Install (${QWEN_DOWNLOAD.replace('about ', '')})`}
          </button>
        )}
        {status.state === 'installed' && voice.settings.speechEngine !== 'qwen' && (
          <button type="button" className="er-btn er-btn-primary" onClick={() => voice.setSettings({ ...voice.settings, speechEngine: 'qwen' })}>
            Read replies in it
          </button>
        )}
        {(status.state === 'installed' || status.state === 'installing' || status.state === 'failed') && (
          <button
            type="button"
            className="er-btn"
            onClick={() => {
              if (voice.settings.speechEngine === 'qwen') voice.setSettings({ ...voice.settings, speechEngine: 'system' })
              void window.eregion.removeQwenVoice()
            }}
          >
            {status.state === 'installing' ? 'Cancel' : 'Remove'}
          </button>
        )}
        {status.state === 'installed' && status.sizeMb !== null && <span className="muted" style={{ fontSize: 13 }}>Takes {(status.sizeMb / 1000).toFixed(1)} GB</span>}
      </div>
    </section>
  )
}

/** Talk mode: hands-free turns in a conversation, with the Talk button beside the mic. */
function TalkModeSettings(): ReactElement {
  const voice = useVoice()
  const { settings } = voice
  const set = (patch: Partial<typeof settings>): void => voice.setSettings({ ...settings, ...patch })
  return (
    <section className="panel" aria-label="Talk mode">
      <h2 style={{ fontSize: 16 }}>Talk mode</h2>
      <span className="muted" style={{ fontSize: 13 }}>
        The Talk button beside the mic turns a conversation hands-free: the mic stays open, what you say is sent when you pause, and replies are read aloud. Your messages go with a note asking the agent to answer in a few spoken sentences, which works with any agent. Talking while it reads stops it.
      </span>
      <div style={{ display: 'grid', gridTemplateColumns: '170px minmax(0, 320px)', gap: '10px 12px', alignItems: 'center' }}>
        <label className="muted" htmlFor="talk-pause">
          Send after a pause
        </label>
        <select id="talk-pause" className="select" value={settings.talkPause} onChange={(event) => set({ talkPause: Number(event.target.value) })}>
          {TALK_PAUSES.map((pause) => (
            <option key={pause.value} value={pause.value}>
              {pause.label}
            </option>
          ))}
        </select>
      </div>
      <Switch label="I wear headphones, so the mic can listen while a system voice reads" checked={settings.talkHeadphones} onChange={(talkHeadphones) => set({ talkHeadphones })} />
      <span className="muted" style={{ fontSize: 13 }}>
        {voice.playsInApp
          ? 'The Qwen voice plays through Eregion, where the mic’s echo cancelling can take it out, so you can usually talk over it without headphones.'
          : "Your system's voice plays outside Eregion, where the mic would hear it, so without headphones talk mode waits for a reply to finish before it listens again. The Qwen voice doesn't have that problem."}
      </span>
      <Switch label="Say what the agent is doing while it works, such as “Run the unit tests”" checked={settings.talkNarrate} onChange={(talkNarrate) => set({ talkNarrate })} />
    </section>
  )
}
