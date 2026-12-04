import { describe, expect, it } from 'vitest'
import { MAX_BODY, agentEntry, freeTitle, importMatch, ipNetwork, monthKey, prepareShare, readJsonObject } from './hits'
import { decodePiece, encodePiece, encodePieceBytes, encodePieceRaw, type SharePiece } from './pianoShare'

const piece: SharePiece = {
  title: 'Funkenflug',
  bpm: 120,
  notes: [
    { midi: 60, beat: 0, dur: 1, velocity: 80, hand: 'R' },
    { midi: 48, beat: 0, dur: 2, velocity: 70, hand: 'L' },
  ],
  model: 'Claude Sonnet 5.5',
  handle: 'wiesson',
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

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

describe('Link öffnen', () => {
  // Eigene Stücke tragen Werte, die der Link rundet; zurück kommen sie gerundet und mit Handle
  const mine = { title: 'Seegang', bpm: 72, notes: [{ midi: 57, beat: 0, dur: 1.333333, velocity: 71, hand: 'L' as const }, { midi: 64, beat: 1.0001, dur: 0.5, velocity: 90 }] }
  const other = { title: 'Seegang', bpm: 90, notes: [{ midi: 60, beat: 0, dur: 1, velocity: 80 }] }
  const viaLink = async (p: SharePiece) => ({ ...(await decodePiece(encodePieceRaw(p))), imported: true })

  it('behält das eigene Stück, wenn der eigene Link dieselben Noten bringt', async () => {
    const back = await viaLink({ ...mine, title: 'Seegang (neu)', model: 'Claude', handle: 'wiesson' })
    const library = [{ ...mine, id: 'a' }, { ...other, title: 'Anderes', id: 'b' }]
    expect(importMatch(library, back)).toEqual({ reuse: library[0] })
  })

  it('macht aus demselben Link beim zweiten Öffnen keine Kopie', async () => {
    const link = await viaLink(other)
    const first = importMatch([{ ...mine, id: 'a' }], link)
    expect(first).toEqual({ title: 'Seegang (2)' })
    const library = [{ ...link, title: 'Seegang (2)', id: 'b' }, { ...mine, id: 'a' }]
    expect(importMatch(library, link)).toEqual({ reuse: library[0] })
  })

  it('ersetzt bei gleichem Titel nichts, sondern zählt weiter', async () => {
    const link = await viaLink(other)
    const library = [{ ...mine, id: 'a' }, { ...mine, title: 'Seegang (2)', bpm: 60, id: 'b' }]
    expect(importMatch(library, link)).toEqual({ title: 'Seegang (3)' })
    expect(importMatch([{ ...mine, title: 'Anders', id: 'a' }], link)).toEqual({ title: 'Seegang' })
  })

  it('schneidet lange Titel nie mitten im Emoji', () => {
    const title = 'a'.repeat(49) + '🎹🎹'
    expect(freeTitle([], title)).toBe('a'.repeat(49) + '🎹 (2)')
  })
})

describe('Netz für die Grenzen', () => {
  it('zählt IPv6 je /64, egal welche Adresse darin', () => {
    const a = ipNetwork('2a02:810b:c3f:ab00:1234:5678:9abc:def0')
    expect(a).toBe('2a02:810b:c3f:ab00::/64')
    expect(ipNetwork('2a02:810b:c3f:ab00::1')).toBe(a)
    expect(ipNetwork('2A02:810B:0C3F:AB00:FFFF:0:0:2')).toBe(a)
    expect(ipNetwork('2a02:810b:c3f:ab01::1')).not.toBe(a)
    expect(ipNetwork('::1')).toBe('0:0:0:0::/64')
    expect(ipNetwork('2001:db8::')).toBe('2001:db8:0:0::/64')
  })

  it('lässt IPv4 ganz, auch in IPv6 verpackt, und lehnt Unsinn ab', () => {
    expect(ipNetwork('203.0.113.7')).toBe('203.0.113.7')
    expect(ipNetwork('::ffff:203.0.113.7')).toBe('203.0.113.7')
    for (const bad of [null, undefined, '', 'local', '1::2::3', '1:2:3:4:5:6:7:8:9', '12345::1', 'g::1']) {
      expect(ipNetwork(bad), String(bad)).toBeUndefined()
    }
  })
})

describe('Agent reicht ein', () => {
  it('nur wenn die Person mitmacht', () => {
    expect(agentEntry(false, undefined)).toEqual({ ok: false, reason: 'off' })
    expect(agentEntry(false, '@wiesson')).toEqual({ ok: false, reason: 'off' })
  })

  it('mit Handle nur, wenn der Agent einen nennt, und nur einen echten', () => {
    expect(agentEntry(true, undefined)).toEqual({ ok: true })
    expect(agentEntry(true, null)).toEqual({ ok: true })
    expect(agentEntry(true, '＠wiesson')).toEqual({ ok: true, handle: 'wiesson' })
    expect(agentEntry(true, 'Arne Wiese')).toEqual({ ok: false, reason: 'handle' })
    expect(agentEntry(true, 42)).toEqual({ ok: false, reason: 'handle' })
  })
})

describe('Body ans Tor', () => {
  const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
    new Request('https://pianobuddy.fyi/app/api/vote', { method: 'POST', body, headers, ...(body instanceof ReadableStream ? { duplex: 'half' } : {}) } as RequestInit)

  it('liest ein JSON-Objekt', async () => {
    expect(await readJsonObject(post('{"device":"x"}'))).toEqual({ device: 'x' })
  })

  it('lehnt alles andere ab, statt abzustürzen', async () => {
    for (const body of ['null', '[1]', '"x"', '42', '{', '']) expect(await readJsonObject(post(body)), body).toBeUndefined()
    expect(await readJsonObject(post(new Uint8Array([0x7b, 0xff, 0x7d])))).toBeUndefined()
    const broken = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"device":'))
        c.error(new Error('abgebrochen'))
      },
    })
    expect(await readJsonObject(post(broken))).toBeUndefined()
  })

  it('liest zu Großes gar nicht erst', async () => {
    expect(await readJsonObject(post('{}', { 'Content-Length': String(MAX_BODY + 1) }))).toBe('too large')
    const big = `{"code":"${'a'.repeat(MAX_BODY)}"}`
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(big))
        c.close()
      },
    })
    expect(await readJsonObject(post(stream))).toBe('too large')
  })
})
