export type ShareNote = { midi: number; beat: number; dur: number; velocity: number; hand?: 'L' | 'R' }
/** `model`: die KI, die das Stück geschrieben hat; `handle`: der X-Handle des Menschen dahinter, ohne @. */
export type SharePiece = { title: string; bpm: number; notes: ShareNote[]; model?: string; handle?: string }

// Version 1: nur Titel und Noten. Version 2 hängt Modell und X-Handle an; geschrieben nur, wenn eins davon gesetzt ist.
const VERSION = 1
const VERSION_FIELDS = 2
const TICKS = 48
export const MAX_NOTES = 512
export const MAX_BEAT = 4096
export const MAX_DUR = 32
const MAX_CODE = 16_384
const MAX_RAW = 16_384
const HAND_BIT = 0x80
const TITLE_BYTES = 255
const TITLE_CHARS = 80
export const FIELD_CHARS = 40
const FIELD_BYTES = 160
// BiDi-Steuerzeichen wie U+202E drehen die Anzeige um („…exe.txt“); ZWJ bleibt, sonst zerfallen Emoji-Folgen
const BIDI = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g
const CONTROL = /[\p{Cc}\u2028\u2029]/gu

function cleanText(text: string, maxChars: number): string {
  const flat = text.replace(BIDI, '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()
  return Array.from(flat).slice(0, maxChars).join('').trim()
}

/** Ein Titel in einer Zeile: ohne Steuer- und BiDi-Zeichen, höchstens 80 Zeichen, nie mitten in einem Zeichen gekürzt. */
export function cleanTitle(title: string): string {
  return cleanText(title, TITLE_CHARS)
}

/** Modellname: dieselben Regeln wie beim Titel, höchstens 40 Zeichen. */
export function cleanField(value: string | undefined): string {
  return typeof value === 'string' ? cleanText(value, FIELD_CHARS) : ''
}

const HANDLE = /^[A-Za-z0-9_]{1,15}$/

/**
 * Der X-Handle aus „@wiesson“, „＠wiesson“, „wiesson“, „x.com/wiesson“ oder „https://twitter.com/wiesson/status/1“,
 * ohne @. Alles andere (Klarnamen, andere Netzwerke) ergibt einen leeren Text.
 */
export function parseHandle(value: string | undefined): string {
  if (typeof value !== 'string') return ''
  const handle = value
    .replace(BIDI, '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^(www\.|mobile\.)/i, '')
    .replace(/^(x|twitter)\.com\//i, '')
    // Japanische und chinesische Tastaturen (und manche Handys) tippen das breite ＠
    .replace(/^[@＠]/, '')
    .split(/[/?#]/)[0]
  return HANDLE.test(handle) ? handle : ''
}

/** Fehlerarten des Codecs: Die Oberfläche übersetzt den Code, Agenten lesen die englische Meldung. */
export type ShareErrorCode = 'invalid' | 'truncated' | 'version' | 'unsupported' | 'range' | 'count'

const ERROR_TEXT: Record<ShareErrorCode, string> = {
  invalid: 'Invalid link',
  truncated: 'Link is cut off',
  version: 'Unknown link version',
  unsupported: 'This browser cannot open the link',
  range: 'Value out of range',
  count: `A piece needs 1 to ${MAX_NOTES} notes`,
}

export class ShareError extends Error {
  readonly code: ShareErrorCode
  constructor(code: ShareErrorCode) {
    super(ERROR_TEXT[code])
    this.name = 'ShareError'
    this.code = code
  }
}

function pushVarint(out: number[], n: number) {
  if (!Number.isFinite(n) || n < 0 || n > 0xffffffff) throw new ShareError('range')
  let v = Math.floor(n)
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80)
    v = Math.floor(v / 128)
  }
  out.push(v)
}

function toBase64Url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new ShareError('invalid')
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
  const s = atob(b64)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

async function compress(bytes: Uint8Array): Promise<Uint8Array> {
  const piped = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(piped).arrayBuffer())
}

/** Bricht ab, sobald mehr herauskommt, als ein gültiges Stück je braucht (Schutz vor Deflate-Bomben). */
async function decompress(bytes: Uint8Array): Promise<Uint8Array> {
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_RAW) {
      await reader.cancel()
      throw new ShareError('invalid')
    }
    chunks.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out
}

function textBytes(text: string, maxBytes: number): Uint8Array {
  const enc = new TextEncoder()
  let chars = Array.from(text)
  let bytes = enc.encode(chars.join(''))
  while (bytes.length > maxBytes) {
    chars = chars.slice(0, -1)
    bytes = enc.encode(chars.join(''))
  }
  return bytes
}

export function encodePieceBytes(piece: SharePiece): Uint8Array {
  if (piece.notes.length < 1 || piece.notes.length > MAX_NOTES) throw new ShareError('count')
  const title = textBytes(cleanTitle(piece.title), TITLE_BYTES)
  const model = textBytes(cleanField(piece.model), FIELD_BYTES)
  const handle = textBytes(parseHandle(piece.handle), FIELD_BYTES)
  const fields = model.length > 0 || handle.length > 0
  const bpm = Math.max(20, Math.min(240, Math.round(piece.bpm)))
  const out: number[] = [fields ? VERSION_FIELDS : VERSION, bpm, title.length, ...title]
  if (fields) out.push(model.length, ...model, handle.length, ...handle)
  pushVarint(out, piece.notes.length)
  const notes = piece.notes
    .map((n) => ({ ...n, tick: Math.round(Math.max(0, Math.min(MAX_BEAT, n.beat)) * TICKS) }))
    .sort((a, b) => a.tick - b.tick || a.midi - b.midi)
  let prev = 0
  for (const n of notes) {
    pushVarint(out, n.tick - prev)
    prev = n.tick
    out.push((n.midi & 0x7f) | (n.hand === 'L' ? HAND_BIT : 0))
    pushVarint(out, Math.max(1, Math.min(MAX_DUR * TICKS, Math.round(n.dur * TICKS))))
    out.push((Math.max(1, Math.min(127, Math.round(n.velocity))) & 0x7f) | (n.hand === 'R' ? HAND_BIT : 0))
  }
  return new Uint8Array(out)
}

/** `untitled` ersetzt einen leeren Titel, in der Sprache der Oberfläche. */
export function decodePieceBytes(bytes: Uint8Array, untitled = 'Untitled'): SharePiece {
  let i = 0
  const byte = () => {
    if (i >= bytes.length) throw new ShareError('truncated')
    return bytes[i++]
  }
  const varint = () => {
    let v = 0
    let scale = 1
    for (let k = 0; k < 5; k++) {
      const b = byte()
      v += (b & 0x7f) * scale
      if (b < 0x80) return v
      scale *= 128
    }
    throw new ShareError('invalid')
  }
  // Der Encoder schreibt nie mehr als die Grenze: Längere Texte kommen nur aus gebauten Links
  const text = (maxChars: number) => {
    const len = byte()
    if (i + len > bytes.length) throw new ShareError('truncated')
    let raw: string
    try {
      raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(i, i + len))
    } catch {
      throw new ShareError('invalid')
    }
    if (Array.from(raw).length > maxChars) throw new ShareError('invalid')
    i += len
    return raw
  }
  const version = byte()
  if (version !== VERSION && version !== VERSION_FIELDS) throw new ShareError('version')
  const bpm = byte()
  if (bpm < 20 || bpm > 240) throw new ShareError('invalid')
  const title = cleanTitle(text(TITLE_CHARS)) || untitled
  const model = version === VERSION_FIELDS ? cleanField(text(FIELD_CHARS)) : ''
  // Was kein X-Handle ist, fällt weg, statt den ganzen Link unbrauchbar zu machen
  const handle = version === VERSION_FIELDS ? parseHandle(text(FIELD_CHARS)) : ''
  const count = varint()
  if (count < 1 || count > MAX_NOTES) throw new ShareError('invalid')
  const notes: ShareNote[] = []
  let tick = 0
  for (let k = 0; k < count; k++) {
    tick += varint()
    const pitch = byte()
    const dur = varint()
    const vel = byte()
    const midi = pitch & 0x7f
    const velocity = vel & 0x7f
    if (midi < 21 || midi > 108 || velocity < 1 || dur < 1 || dur > MAX_DUR * TICKS || tick > MAX_BEAT * TICKS) {
      throw new ShareError('invalid')
    }
    const hand = pitch & HAND_BIT ? 'L' : vel & HAND_BIT ? 'R' : undefined
    notes.push({ midi, beat: tick / TICKS, dur: dur / TICKS, velocity, ...(hand ? { hand } : {}) })
  }
  if (i !== bytes.length) throw new ShareError('invalid')
  return { title, bpm, notes, ...(model ? { model } : {}), ...(handle ? { handle } : {}) }
}

/** Sofort verfügbar, dafür länger: für Links, die nicht auf die Komprimierung warten können. */
export function encodePieceRaw(piece: SharePiece): string {
  return `r${toBase64Url(encodePieceBytes(piece))}`
}

/** `z…` ist deflate-komprimiert, `r…` roh für Browser ohne CompressionStream. */
export async function encodePiece(piece: SharePiece): Promise<string> {
  const raw = encodePieceBytes(piece)
  if (typeof CompressionStream === 'undefined') return `r${toBase64Url(raw)}`
  return `z${toBase64Url(await compress(raw))}`
}

export async function decodePiece(code: string, untitled = 'Untitled'): Promise<SharePiece> {
  try {
    if (code.length < 2 || code.length > MAX_CODE) throw new ShareError('invalid')
    const kind = code[0]
    const body = fromBase64Url(code.slice(1))
    if (kind === 'r') return decodePieceBytes(body, untitled)
    if (kind === 'z') {
      if (typeof DecompressionStream === 'undefined') throw new ShareError('unsupported')
      return decodePieceBytes(await decompress(body), untitled)
    }
    throw new ShareError('invalid')
  } catch (err) {
    // atob und DecompressionStream werfen eigene Fehler: nach außen gibt es nur Codes
    throw err instanceof ShareError ? err : new ShareError('invalid')
  }
}
