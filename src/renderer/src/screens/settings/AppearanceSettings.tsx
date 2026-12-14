import { useEffect, useState, type ReactElement } from 'react'
import { Markdown } from '../../components/Markdown'
import { Switch } from '../../components/ui'
import { useSkim } from '../../skim'
import { useThemeChoice, type ThemeChoice } from '../../theme'

const CHOICES: { id: ThemeChoice; label: string; detail: string }[] = [
  { id: 'light', label: 'Light', detail: 'Light screens, with the agent conversation on a light panel.' },
  { id: 'dark', label: 'Dark', detail: 'Dark screens throughout, easier on the eyes at night.' },
  { id: 'system', label: 'Match the system', detail: "Light or Dark, following your computer's setting as it changes." }
]

/** How the app looks and reads: the theme (Light, Dark, or following the system; code views stay dark in both) and skim reading. */
export function AppearanceSettings(): ReactElement {
  const [choice, setChoice] = useThemeChoice()
  return (
    <>
      <ThemeSection choice={choice} setChoice={setChoice} />
      <ReadingSection />
      <TerminalSection />
    </>
  )
}

/** The terminal panel (Ctrl+`): its font size, and whether quitting asks while programs run in it. */
function TerminalSection(): ReactElement {
  const [size, setSize] = useState(13)
  const [ask, setAsk] = useState(true)
  useEffect(() => {
    void window.eregion.getSetting('terminal.fontSize', 13).then((value) => typeof value === 'number' && setSize(value))
    void window.eregion.getSetting('terminal.askBeforeQuit', true).then((value) => typeof value === 'boolean' && setAsk(value))
  }, [])
  const changeSize = (value: number): void => {
    const next = Math.min(24, Math.max(9, Math.round(value)))
    setSize(next)
    void window.eregion.setSetting('terminal.fontSize', next).then(() => window.dispatchEvent(new CustomEvent('eregion-terminal-font', { detail: next })))
  }
  return (
    <section className="panel" aria-label="Terminal" style={{ gap: 12 }}>
      <h2 style={{ fontSize: 17 }}>Terminal</h2>
      <span className="muted" style={{ fontSize: 13 }}>
        Ctrl+` opens a terminal along the bottom of the window, in the folder of the ticket, review or repo you're on, running your own shell. Its colours follow the theme. It uses MesloLGS NF, included with Eregion, so powerlevel10k's icons show without installing a font.
      </span>
      <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
        Font size
        <input className="input" type="number" min={9} max={24} value={size} style={{ width: 80 }} onChange={(event) => changeSize(Number(event.target.value) || 13)} />
        <span className="muted">px</span>
      </label>
      <Switch
        label="Ask before quitting when programs are running in a terminal"
        checked={ask}
        onChange={(value) => {
          setAsk(value)
          void window.eregion.setSetting('terminal.askBeforeQuit', value)
        }}
      />
    </section>
  )
}

const SAMPLE = 'Skim reading sets the start of every word in bold. Your eye hops from one bold start to the next, and your head fills in the rest, so a long plan or a long answer is quicker to get through.'

/** Skim reading: on or off, with a sample that shows what it does. */
function ReadingSection(): ReactElement {
  const { on, setOn } = useSkim()
  return (
    <section className="panel" aria-label="Reading" style={{ gap: 12 }}>
      <h2 style={{ fontSize: 17 }}>Reading</h2>
      <Switch label="Skim reading" checked={on} onChange={setOn} />
      <div style={{ maxWidth: '72ch', padding: '12px 14px', borderRadius: 10, background: 'var(--surface-25, #F7F8FB)' }}>
        <Markdown source={SAMPLE} skim={on} />
      </div>
      <span className="muted" style={{ fontSize: 13 }}>
        It applies wherever Eregion shows writing: what agents say, plan.md, spec.md, the other output files, ticket descriptions and PR comments. Code is left as it is. The same switch sits at the top of the conversation, the plan and the Outputs tab.
      </span>
    </section>
  )
}

function ThemeSection({ choice, setChoice }: { choice: ThemeChoice; setChoice: (value: ThemeChoice) => void }): ReactElement {
  return (
    <section className="panel" aria-label="Theme" style={{ gap: 12 }}>
      <h2 style={{ fontSize: 17 }}>Theme</h2>
      <div role="radiogroup" aria-label="Theme" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
        {CHOICES.map((option) => (
          <label
            key={option.id}
            style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12, borderRadius: 12, cursor: 'pointer', border: `2px solid ${choice === option.id ? 'var(--primary-600)' : 'var(--border-200)'}`, background: 'var(--surface-0)' }}
          >
            <Preview theme={option.id} />
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input type="radio" name="theme" checked={choice === option.id} onChange={() => setChoice(option.id)} />
              <strong>{option.label}</strong>
            </span>
            <span className="muted" style={{ fontSize: 13 }}>
              {option.detail}
            </span>
          </label>
        ))}
      </div>
      <span className="muted" style={{ fontSize: 13 }}>
        Diffs and other code stay on a dark background in both themes.
      </span>
    </section>
  )
}

/** A small picture of the theme: a sidebar, a card, and a line of text. */
function Preview({ theme }: { theme: ThemeChoice }): ReactElement {
  const swatch = (dark: boolean): ReactElement => (
    <span style={{ display: 'flex', flex: 1, height: 56, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border-200)', background: dark ? '#0d161e' : '#eaf8fb' }}>
      <span style={{ width: 16, background: dark ? '#0d2533' : '#0b6594' }} />
      <span style={{ flex: 1, margin: 8, borderRadius: 6, background: dark ? '#15202a' : '#ffffff', display: 'flex', flexDirection: 'column', gap: 4, padding: 6 }}>
        <span style={{ height: 4, width: '70%', borderRadius: 2, background: dark ? '#e4edf2' : '#12263a' }} />
        <span style={{ height: 4, width: '45%', borderRadius: 2, background: dark ? '#9db0bd' : '#4d5b6e' }} />
      </span>
    </span>
  )
  return (
    <span style={{ display: 'flex', gap: 4 }}>
      {theme === 'system' ? (
        <>
          {swatch(false)}
          {swatch(true)}
        </>
      ) : (
        swatch(theme === 'dark')
      )}
    </span>
  )
}
