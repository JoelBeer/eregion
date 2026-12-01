import { createContext, useContext, useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { skimPieces } from '@shared/skim'

interface Skim {
  on: boolean
  setOn: (on: boolean) => void
}

const SETTING = 'reading.skim'

const SkimContext = createContext<Skim>({ on: false, setOn: () => undefined })

/** Skim reading for the whole window: one setting, switched in Settings › Appearance, used everywhere you read. */
export function SkimProvider({ children }: { children: ReactNode }): ReactElement {
  const [on, setOnState] = useState(false)
  useEffect(() => {
    void window.eregion.getSetting(SETTING, false).then((saved) => setOnState(saved === true))
  }, [])
  const setOn = (value: boolean): void => {
    setOnState(value)
    void window.eregion.setSetting(SETTING, value)
  }
  return <SkimContext.Provider value={{ on, setOn }}>{children}</SkimContext.Provider>
}

export function useSkim(): Skim {
  return useContext(SkimContext)
}

/** Text with the start of each word in bold. */
export function skim(text: string, keyPrefix: string | number = 's'): ReactNode[] {
  return skimPieces(text).map((piece, index) =>
    piece.bold ? (
      <b key={`${keyPrefix}-${index}`} className="er-skim">
        {piece.text}
      </b>
    ) : (
      piece.text
    )
  )
}
