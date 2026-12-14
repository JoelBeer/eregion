import { describe, expect, it } from 'vitest'
import type { AgentEvent } from './agent'
import { isNoise, pickVoice, repliesToSpeak, speakable, speakableSoFar, speaksNext, speechChunks, voiceLabel, voicesFor } from './speech'

describe('speakable', () => {
  it('keeps the prose and drops code, tables and formatting', () => {
    const reply = [
      '## What I found',
      '',
      'The test fails because **`login()`** returns early. See [the docs](https://example.com/docs).',
      '',
      '```ts',
      'const x = 1',
      '```',
      '',
      '| File | Change |',
      '| --- | --- |',
      '| a.ts | b |',
      '',
      '- Fixed `src/main/agents/session.ts`',
      '- Ran the tests',
      '',
      'Raw link: https://example.com/a?b=c'
    ].join('\n')
    expect(speakable(reply)).toBe('What I found. The test fails because login() returns early. See the docs. Fixed session.ts. Ran the tests. Raw link: a link.')
  })

  it("leaves snake_case and paths' underscores alone, and strips italics", () => {
    expect(speakable('Set *max_tokens* in my_config and _restart_ it')).toBe('Set max_tokens in my_config and restart it.')
  })

  it('says nothing for a reply that is only code', () => {
    expect(speakable('```\nnpm test\n```')).toBe('')
  })
})

describe('speechChunks', () => {
  it('splits into sentences', () => {
    expect(speechChunks('One. Two? Three! Four')).toEqual(['One.', 'Two?', 'Three!', 'Four'])
  })

  it('keeps version numbers and file names in one piece', () => {
    expect(speechChunks('Bumped to 1.2.3 in package.json. Done.')).toEqual(['Bumped to 1.2.3 in package.json.', 'Done.'])
  })

  it('breaks a very long sentence at a comma or a space', () => {
    const chunks = speechChunks(`${'word '.repeat(30)}and, ${'more '.repeat(30)}`.trim(), 100)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(100)
    expect(chunks.join(' ').replace(/\s+/g, ' ')).toBe(`${'word '.repeat(30)}and, ${'more '.repeat(30)}`.trim())
  })
})

describe('repliesToSpeak', () => {
  const events: AgentEvent[] = [
    { kind: 'user', text: 'typed', dictated: false },
    { kind: 'text', text: 'reply to typed' },
    { kind: 'user', text: 'spoken', dictated: true },
    { kind: 'tool', id: '1', name: 'Read', summary: 'read a.ts' },
    { kind: 'text', text: 'reply to spoken' },
    { kind: 'text', text: 'and more' }
  ]

  it('reads only replies to a spoken message when set to follow how you spoke', () => {
    expect(repliesToSpeak(events, 0, 'dictated')).toEqual(['reply to spoken', 'and more'])
  })

  it('reads replies to any message of yours, typed or spoken, when set to sent', () => {
    expect(repliesToSpeak(events, 0, 'sent')).toEqual(['reply to typed', 'reply to spoken', 'and more'])
  })

  it('keeps an agent that started on its own quiet until you write to it, except when set to always', () => {
    const stage: AgentEvent[] = [
      { kind: 'text', text: 'Reading the plan' },
      { kind: 'text', text: 'Tests pass' },
      { kind: 'user', text: 'Also check the signup page', dictated: false },
      { kind: 'text', text: 'Checked it' }
    ]
    expect(repliesToSpeak(stage, 0, 'sent')).toEqual(['Checked it'])
    expect(repliesToSpeak(stage, 0, 'dictated')).toEqual([])
    expect(repliesToSpeak(stage, 0, 'always')).toEqual(['Reading the plan', 'Tests pass', 'Checked it'])
  })

  it('reads every new reply when set to always, and none when off', () => {
    expect(repliesToSpeak(events, 0, 'always')).toEqual(['reply to typed', 'reply to spoken', 'and more'])
    expect(repliesToSpeak(events, 0, 'off')).toEqual([])
  })

  it('reads only what arrived from the given point, judging by the message before it', () => {
    expect(repliesToSpeak(events, 5, 'dictated')).toEqual(['and more'])
  })
})

describe('speaksNext', () => {
  it('follows the message the reply would answer', () => {
    const spoken: AgentEvent[] = [{ kind: 'user', text: 'hi', dictated: true }, { kind: 'tool', id: '1', name: 'Read', summary: 'read a.ts' }]
    const typed: AgentEvent[] = [{ kind: 'user', text: 'hi', dictated: false }]
    expect(speaksNext(spoken, 'dictated')).toBe(true)
    expect(speaksNext(typed, 'dictated')).toBe(false)
    expect(speaksNext(typed, 'sent')).toBe(true)
    expect(speaksNext([], 'sent')).toBe(false)
    expect(speaksNext([], 'always')).toBe(true)
    expect(speaksNext(spoken, 'off')).toBe(false)
  })
})

describe('speakableSoFar', () => {
  const upTo = (draft: string): string => draft.slice(0, speakableSoFar(draft))

  it('reads up to the last finished sentence', () => {
    expect(upTo('I found it. The login check ret')).toBe('I found it.')
    expect(upTo('Is that right? Then I')).toBe('Is that right?')
    expect(upTo('Nothing finished yet')).toBe('')
  })

  it("doesn't take a dot in a version or a file name for the end of a sentence", () => {
    expect(upTo('Bumped it to 1.2.3 in package.json')).toBe('')
  })

  it('reads finished lines, such as list items, whole', () => {
    expect(upTo('Two things:\n- the login\n- the sign')).toBe('Two things:\n- the login\n')
  })

  it('waits for a code block or a table row to finish', () => {
    expect(upTo('Run this.\n```\nnpm test. Then')).toBe('Run this.\n')
    expect(upTo('Run this.\n```\nnpm test\n```\nThen go. And')).toBe('Run this.\n```\nnpm test\n```\nThen go.')
    expect(upTo('Here.\n| a. b | c')).toBe('Here.\n')
  })
})

describe('isNoise', () => {
  it("treats Whisper's words for silence and noise as nothing said", () => {
    for (const text of ['', ' [BLANK_AUDIO]', '(wind blowing)', '*coughs*', 'you', 'Thank you.', 'Thanks for watching!']) expect(isNoise(text)).toBe(true)
  })

  it('keeps anything you actually said', () => {
    for (const text of ['Yes.', 'Fix the login page', 'Thank you, now run the tests']) expect(isNoise(text)).toBe(false)
  })
})

describe('pickVoice', () => {
  const voice = (name: string, lang: string): { name: string; lang: string; voiceURI: string; localService: boolean } => ({ name, lang, voiceURI: name, localService: true })
  const voices = [voice('Aaron', 'en-US'), voice('Zarvox', 'en-US'), voice('Samantha', 'en-US'), voice('Daniel (English (United Kingdom))', 'en-GB'), voice('Eddy (English (United Kingdom))', 'en-GB'), voice('Thomas', 'fr-FR')]

  it('leaves out novelty voices and other languages', () => {
    expect(voicesFor(voices, 'en').map((v) => v.name)).not.toContain('Zarvox')
    expect(voicesFor(voices, 'fr').map((v) => v.name)).toEqual(['Thomas'])
  })

  it('prefers a natural voice in your own locale', () => {
    expect(pickVoice(voices, 'en', 'en-GB', null)?.name).toBe('Daniel (English (United Kingdom))')
    expect(pickVoice(voices, 'en', 'en-US', null)?.name).toBe('Samantha')
  })

  it('prefers a downloaded Premium voice over everything', () => {
    expect(pickVoice([...voices, voice('Zoe (Premium)', 'en-US')], 'en', 'en-GB', null)?.name).toBe('Zoe (Premium)')
  })

  it('names voices briefly, keeping their quality', () => {
    expect(voiceLabel({ name: 'Daniel (English (United Kingdom))', lang: 'en-GB' })).toBe('Daniel · en-GB')
    expect(voiceLabel({ name: 'Zoe (Premium)', lang: 'en-US' })).toBe('Zoe (Premium) · en-US')
  })

  it('keeps the voice you chose while it is still installed', () => {
    expect(pickVoice(voices, 'en', 'en-GB', 'Aaron')?.name).toBe('Aaron')
    expect(pickVoice(voices, 'en', 'en-GB', 'Gone')?.name).toBe('Daniel (English (United Kingdom))')
  })
})

describe('sayCode', () => {
  it('says code names as words', async () => {
    const { sayCode } = await import('./speech')
    expect(sayCode('The hook calls applyCaseStatusRule() on CaseFile.php.')).toBe('The hook calls apply case status rule on case file.')
    expect(sayCode('MAX_EXPORT_ROWS and ExportController::store and `stg_case_files`')).toBe('max export rows and export controller store and stg case files')
    expect(sayCode('The API returns a ULID, as before.')).toBe('The API returns a ULID, as before.')
  })
})
