import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './tokens.css'
import './ds.css'
import './theme.css'
import './app.css'
import { App } from './App'
import { QuietProvider } from './quiet'
import { SkimProvider } from './skim'
import { VoiceProvider } from './voice/voice'
import { createHttpBridge } from './dev/httpBridge'
import { initTheme } from './theme'

// In Electron the preload script provides window.eregion. The web preview has no preload.
if (!('eregion' in window)) {
  ;(window as Window).eregion = createHttpBridge()
}
initTheme()

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <QuietProvider>
      <SkimProvider>
        <VoiceProvider>
          <App />
        </VoiceProvider>
      </SkimProvider>
    </QuietProvider>
  </StrictMode>
)
