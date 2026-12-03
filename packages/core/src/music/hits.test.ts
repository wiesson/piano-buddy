import { describe, expect, it } from 'vitest'
import { monthKey, parseXHandle, prepareShare } from './hits'
import { encodePiece, encodePieceBytes, encodePieceRaw, type SharePiece } from './pianoShare'

const piece: SharePiece = {
  title: 'Funkenflug',
  bpm: 120,
  notes: [
    { midi: 60, beat: 0, dur: 1, velocity: 80, hand: 'R' },
    { midi: 48, beat: 0, dur: 2, velocity: 70, hand: 'L' },
  ],
  model: 'Claude Sonnet 5.5',
  author: 'x.com/wiesson',
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

describe('X-Handle', () => {
  it.each([
    ['@wiesson', 'wiesson'],
    ['＠wiesson', 'wiesson'],
    ['wiesson', 'wiesson'],
    ['x.com/wiesson', 'wiesson'],
    ['https://x.com/wiesson/status/123', 'wiesson'],
    ['https://mobile.twitter.com/Wies_son?s=21', 'Wies_son'],
    ['  @wiesson  ', 'wiesson'],
  ])('liest %s als %s', (input, handle) => {
    expect(parseXHandle(input)).toBe(handle)
  })

  it.each(['Arne Wiese', 'wiesson.dev', 'a_very_long_handle_name', 'x.com/home', 'x.com/i/flow', 'linkedin.com/in/arne', '@wie$son'])(
    'lehnt %s ab',
    (input) => {
      expect(parseXHandle(input)).toBeNull()
    },
  )

  it('lässt leere Eingaben leer', () => {
    expect(parseXHandle('')).toBeUndefined()
    expect(parseXHandle(' @ ')).toBeUndefined()
    expect(parseXHandle(undefined)).toBeUndefined()
  })
})

describe('Monat des Wettbewerbs', () => {
  it('folgt der Berliner Zeit, auch über den Jahreswechsel und die Zeitumstellung', () => {
    expect(monthKey(Date.parse('2026-11-30T22:59:59Z'))).toBe('2026-11')
    expect(monthKey(Date.parse('2026-11-30T23:00:00Z'))).toBe('2026-12')
    expect(monthKey(Date.parse('2026-12-31T23:00:00Z'))).toBe('2027-01')
    // Sommerzeit: Mitternacht in Berlin ist 22:00 UTC
    expect(monthKey(Date.parse('2026-06-30T22:00:00Z'))).toBe('2026-07')
    expect(monthKey(Date.parse('2026-06-30T21:59:59Z'))).toBe('2026-06')
  })
})

describe('Stück für den Server vorbereiten', () => {
  it('ergibt für dasselbe Stück denselben Code, egal ob roh oder komprimiert geteilt', async () => {
    const a = await prepareShare(encodePieceRaw(piece))
    const b = await prepareShare(await encodePiece(piece))
    expect(b.code).toBe(a.code)
    expect(b.codeHash).toBe(a.codeHash)
    expect(a).toMatchObject({ title: 'Funkenflug', bpm: 120, noteCount: 2, seconds: 1, model: 'Claude Sonnet 5.5', handle: 'wiesson' })
  })

  it('erkennt dieselben Noten unter anderem Titel, mit anderer Lautstärke oder Hand', async () => {
    const a = await prepareShare(encodePieceRaw(piece))
    const b = await prepareShare(
      encodePieceRaw({ ...piece, title: 'Kopie', model: undefined, notes: piece.notes.map((n) => ({ ...n, velocity: 81, hand: undefined })) }),
    )
    expect(b.notesHash).toBe(a.notesHash)
    expect(b.codeHash).not.toBe(a.codeHash)
    const c = await prepareShare(encodePieceRaw({ ...piece, bpm: 121 }))
    expect(c.notesHash).not.toBe(a.notesHash)
  })

  it('lehnt gebaute Codes ab', async () => {
    const bytes = encodePieceBytes(piece)
    const extra = new Uint8Array([...bytes, 0])
    const badVersion = new Uint8Array(bytes)
    badVersion[0] = 9
    const silent = Uint8Array.from(bytes)
    silent[silent.length - 1] = 0 // Lautstärke 0 schreibt der Encoder nie
    for (const code of [`r${b64(extra)}`, `r${b64(badVersion)}`, `r${b64(silent)}`, 'r', 'q' + b64(bytes), `r${b64(bytes)}!`, 'z' + 'A'.repeat(40)]) {
      await expect(prepareShare(code), code.slice(0, 12)).rejects.toThrow()
    }
  })
})
