import { describe, expect, it } from 'vitest'
import {
  ShareError,
  decodePiece,
  decodePieceBytes,
  encodePiece,
  encodePieceBytes,
  parseHandle,
  type SharePiece,
} from './pianoShare'

const piece: SharePiece = {
  title: 'Ereignishorizont – Größe',
  bpm: 80,
  notes: [
    { midi: 45, beat: 0, dur: 3.9, velocity: 56, hand: 'L' },
    { midi: 69, beat: 0, dur: 0.45, velocity: 48, hand: 'R' },
    { midi: 76, beat: 0.5, dur: 0.45, velocity: 40 },
    { midi: 84, beat: 60, dur: 6, velocity: 127, hand: 'R' },
  ],
}

describe('Stück teilen per Link', () => {
  it('kommt nach Hin- und Rückweg gleich an, Takte auf 1/48 genau', async () => {
    const back = await decodePiece(await encodePiece(piece))
    expect(back.title).toBe(piece.title)
    expect(back.bpm).toBe(80)
    expect(back.notes).toHaveLength(4)
    for (const n of piece.notes) {
      const m = back.notes.find((x) => x.midi === n.midi && Math.abs(x.beat - n.beat) < 1 / 48)
      expect(m, `Note ${n.midi}`).toBeDefined()
      expect(Math.abs(m!.dur - n.dur)).toBeLessThanOrEqual(1 / 96)
      expect(m!.velocity).toBe(n.velocity)
      expect(m!.hand).toBe(n.hand)
    }
  })

  it('ergibt einen Link ohne Zeichen, die in einer URL kodiert werden müssten', async () => {
    expect(await encodePiece(piece)).toMatch(/^[zr][A-Za-z0-9_-]+$/)
  })

  it('liest auch die unkomprimierte Form', async () => {
    const bytes = encodePieceBytes(piece)
    const raw = `r${btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
    expect((await decodePiece(raw)).notes).toHaveLength(4)
  })

  it('lehnt kaputte oder manipulierte Links ab', async () => {
    const code = await encodePiece(piece)
    await expect(decodePiece('')).rejects.toThrow()
    await expect(decodePiece('x' + code.slice(1))).rejects.toThrow()
    await expect(decodePiece(code.slice(0, 12))).rejects.toThrow()
    await expect(decodePiece('z!!!')).rejects.toThrow()
    const bytes = encodePieceBytes(piece)
    expect(() => decodePieceBytes(bytes.slice(0, bytes.length - 1))).toThrow()
    const outOfRange = Uint8Array.from(bytes)
    outOfRange[1] = 250
    expect(() => decodePieceBytes(outOfRange)).toThrow()
  })

  it('bricht eine Deflate-Bombe ab, statt den Speicher zu füllen', async () => {
    const huge = new Uint8Array(5_000_000)
    const piped = new Blob([huge]).stream().pipeThrough(new CompressionStream('deflate-raw'))
    const bomb = new Uint8Array(await new Response(piped).arrayBuffer())
    let s = ''
    for (const b of bomb) s += String.fromCharCode(b)
    const code = `z${btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
    expect(code.length).toBeLessThan(16_384)
    await expect(decodePiece(code)).rejects.toMatchObject({ code: 'invalid' })
  })

  it('lehnt zu lange Links ab, bevor es dekodiert', async () => {
    await expect(decodePiece(`z${'A'.repeat(20_000)}`)).rejects.toMatchObject({ code: 'invalid' })
  })

  it('meldet jeden Fehler beim Öffnen als Code, auch die des Browsers', async () => {
    await expect(decodePiece('zA')).rejects.toBeInstanceOf(ShareError)
    await expect(decodePiece('rAAAAA')).rejects.toBeInstanceOf(ShareError)
  })

  it('hängt nicht bei absurden Taktzahlen und liefert nur dekodierbare Links', async () => {
    const wild: SharePiece = { title: 'Weit', bpm: 90, notes: [{ midi: 60, beat: 1e307, dur: 1e9, velocity: 80 }] }
    const back = await decodePiece(await encodePiece(wild))
    expect(back.notes[0].beat).toBe(4096)
    expect(back.notes[0].dur).toBe(32)
  })

  it('weist ein Stück ohne Noten ab', () => {
    expect(() => encodePieceBytes({ title: 'Leer', bpm: 90, notes: [] })).toThrow()
  })

  it('gibt leeren Titeln einen Namen und kürzt lange Titel an Zeichengrenzen', async () => {
    const blank = await decodePiece(await encodePiece({ ...piece, title: '   ' }), 'Ohne Titel')
    expect(blank.title).toBe('Ohne Titel')
    const long = await decodePiece(await encodePiece({ ...piece, title: '🎹'.repeat(120) }))
    expect(long.title).not.toContain('�')
    expect(Array.from(long.title).every((c) => c === '🎹')).toBe(true)
  })

  it('lehnt einen Titel mit kaputtem UTF-8 ab, statt Ersatzzeichen zu zeigen', () => {
    const bytes = new Uint8Array([1, 90, 3, 0x41, 0xff, 0x42, 1, 0, 60, 48, 80])
    expect(() => decodePieceBytes(bytes)).toThrow(expect.objectContaining({ code: 'invalid' }))
  })

  it('entfernt Steuer- und BiDi-Zeichen aus dem Titel eines gebauten Links', () => {
    const title = new TextEncoder().encode('Lied\u202Etxt.exe\nZeile\u2066zwei\u0007')
    const bytes = new Uint8Array([1, 90, title.length, ...title, 1, 0, 60, 48, 80])
    expect(decodePieceBytes(bytes).title).toBe('Liedtxt.exe Zeilezwei')
  })

  it('schreibt Steuer- und BiDi-Zeichen gar nicht erst in den Link', async () => {
    const back = await decodePiece(await encodePiece({ ...piece, title: '  Morgen\t\u202Egrau\r\n ' }))
    expect(back.title).toBe('Morgen grau')
  })

  it('behält Emoji-Folgen mit ZWJ und schneidet am 80. Zeichen kein Emoji entzwei', async () => {
    const zwj = await decodePiece(await encodePiece({ ...piece, title: '👩‍💻 Nachtschicht' }))
    expect(zwj.title).toBe('👩‍💻 Nachtschicht')
    const edge = await decodePiece(await encodePiece({ ...piece, title: 'a'.repeat(79) + '🎹b' }))
    expect(edge.title).toBe('a'.repeat(79) + '🎹')
  })

  it('lehnt einen gebauten Link mit mehr als 80 Zeichen Titel ab', () => {
    const title = new TextEncoder().encode('a'.repeat(81))
    const bytes = new Uint8Array([1, 90, title.length, ...title, 1, 0, 60, 48, 80])
    expect(() => decodePieceBytes(bytes)).toThrow(expect.objectContaining({ code: 'invalid' }))
    const ok = new TextEncoder().encode('a'.repeat(80))
    expect(decodePieceBytes(new Uint8Array([1, 90, ok.length, ...ok, 1, 0, 60, 48, 80])).title).toHaveLength(80)
  })

  it('schreibt ohne Modell und Handle weiter Version 1, Byte für Byte wie bisher', () => {
    const bytes = encodePieceBytes({ ...piece, model: '  ', handle: 'Arne Wiese' })
    expect(bytes[0]).toBe(1)
    expect(bytes).toEqual(encodePieceBytes(piece))
  })

  it('öffnet einen Link der Version 1 ohne Modell und Handle', () => {
    const v1 = new Uint8Array([1, 90, 4, 0x4c, 0x69, 0x65, 0x64, 1, 0, 60, 48, 80])
    const back = decodePieceBytes(v1)
    expect(back.title).toBe('Lied')
    expect(back).not.toHaveProperty('model')
    expect(back).not.toHaveProperty('handle')
  })

  it('trägt Modell und X-Handle in Version 2 hin und zurück, den Handle ohne @', async () => {
    const shared = { ...piece, model: 'Claude Sonnet 5.5 · Größe', handle: '@wiesson' }
    const code = await encodePiece(shared)
    const back = await decodePiece(code)
    expect(back.model).toBe('Claude Sonnet 5.5 · Größe')
    expect(back.handle).toBe('wiesson')
    expect(back.title).toBe(piece.title)
    expect(back.notes).toHaveLength(4)
    expect(encodePieceBytes(shared)[0]).toBe(2)
  })

  it('trägt auch nur ein Feld, das andere bleibt leer', async () => {
    const onlyModel = await decodePiece(await encodePiece({ ...piece, model: 'ChatGPT' }))
    expect(onlyModel.model).toBe('ChatGPT')
    expect(onlyModel).not.toHaveProperty('handle')
    const onlyHandle = await decodePiece(await encodePiece({ ...piece, handle: 'arne_w' }))
    expect(onlyHandle.handle).toBe('arne_w')
    expect(onlyHandle).not.toHaveProperty('model')
  })

  it('bereinigt das Modell wie Titel und kürzt es auf 40 Zeichen', async () => {
    const back = await decodePiece(await encodePiece({ ...piece, model: ' Chat\u202EGPT\n4 ' + 'x'.repeat(29) + '🎹y' }))
    expect(back.model).toBe('ChatGPT 4 ' + 'x'.repeat(29) + '🎹')
  })

  it('liest den X-Handle aus den üblichen Schreibweisen und nur daraus', () => {
    const valid = [
      '@wiesson',
      '＠wiesson',
      'wiesson',
      ' x.com/wiesson ',
      'https://x.com/wiesson',
      'https://twitter.com/wiesson/status/1',
      'www.x.com/wiesson?s=20',
      'mobile.twitter.com/wiesson',
      'wies\u202Eson',
    ]
    for (const input of valid) {
      expect(parseHandle(input), input).toBe('wiesson')
    }
    expect(parseHandle('a_1')).toBe('a_1')
    for (const input of ['Arne Wiese', 'linkedin.com/in/arne', '@@wiesson', '＠@wiesson', 'x'.repeat(16), 'wie-sson', 'x.com', '', 'jürgen']) {
      expect(parseHandle(input), input).toBe('')
    }
  })

  it('lässt Freitext im Handle-Feld eines Links weg, statt den Link abzulehnen', () => {
    const enc = (s: string) => [...new TextEncoder().encode(s)]
    const v2 = new Uint8Array([2, 90, 4, ...enc('Lied'), 0, 10, ...enc('Arne Wiese'), 1, 0, 60, 48, 80])
    const back = decodePieceBytes(v2)
    expect(back).not.toHaveProperty('handle')
    const older = new Uint8Array([2, 90, 4, ...enc('Lied'), 0, 8, ...enc('@wiesson'), 1, 0, 60, 48, 80])
    expect(decodePieceBytes(older).handle).toBe('wiesson')
  })

  it('lehnt gebaute Links der Version 2 mit zu langem oder kaputtem Feld ab', () => {
    const enc = (s: string) => [...new TextEncoder().encode(s)]
    const v2 = (model: number[], handle: number[]) =>
      new Uint8Array([2, 90, 4, ...enc('Lied'), model.length, ...model, handle.length, ...handle, 1, 0, 60, 48, 80])
    expect(decodePieceBytes(v2(enc('m'.repeat(40)), enc('@a'))).model).toHaveLength(40)
    expect(() => decodePieceBytes(v2(enc('m'.repeat(41)), []))).toThrow(expect.objectContaining({ code: 'invalid' }))
    expect(() => decodePieceBytes(v2([], [0x41, 0xc3]))).toThrow(expect.objectContaining({ code: 'invalid' }))
    expect(() => decodePieceBytes(new Uint8Array([2, 90, 4, ...enc('Lied'), 9, 0x41]))).toThrow(
      expect.objectContaining({ code: 'truncated' }),
    )
  })

  it('meldet eine unbekannte Version als version', () => {
    expect(() => decodePieceBytes(new Uint8Array([3, 90, 0, 1, 0, 60, 48, 80]))).toThrow(
      expect.objectContaining({ code: 'version' }),
    )
  })

  it('hält ein Stück mit 200 Noten unter 1200 Zeichen', async () => {
    const notes = Array.from({ length: 200 }, (_, i) => ({ midi: 60 + (i % 8), beat: i / 2, dur: 0.45, velocity: 60 + (i % 30), hand: 'R' as const }))
    expect((await encodePiece({ title: 'Lang', bpm: 90, notes })).length).toBeLessThan(1200)
  })
})
