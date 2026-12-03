export type ShareNote = { midi: number; beat: number; dur: number; velocity: number; hand?: 'L' | 'R' }
export type SharePiece = { title: string; bpm: number; notes: ShareNote[] }

const VERSION = 1
const TICKS = 48
export const MAX_NOTES = 512
export const MAX_BEAT = 4096
export const MAX_DUR = 32
const MAX_CODE = 16_384
const MAX_RAW = 16_384
const HAND_BIT = 0x80
const TITLE_BYTES = 255

function pushVarint(out: number[], n: number) {
  if (!Number.isFinite(n) || n < 0 || n > 0xffffffff) throw new Error('Wert außerhalb des Bereichs')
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
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('Ungültiger Link')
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
      throw new Error('Ungültiger Link')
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

function titleBytes(title: string): Uint8Array {
  const enc = new TextEncoder()
  let chars = Array.from(title.trim()).slice(0, 80)
  let bytes = enc.encode(chars.join(''))
  while (bytes.length > TITLE_BYTES) {
    chars = chars.slice(0, -1)
    bytes = enc.encode(chars.join(''))
  }
  return bytes
}

export function encodePieceBytes(piece: SharePiece): Uint8Array {
  if (piece.notes.length < 1 || piece.notes.length > MAX_NOTES) throw new Error(`1 bis ${MAX_NOTES} Noten`)
  const title = titleBytes(piece.title)
  const out: number[] = [VERSION, Math.max(20, Math.min(240, Math.round(piece.bpm))), title.length, ...title]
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

export function decodePieceBytes(bytes: Uint8Array): SharePiece {
  let i = 0
  const byte = () => {
    if (i >= bytes.length) throw new Error('Link ist abgeschnitten')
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
    throw new Error('Ungültiger Link')
  }
  if (byte() !== VERSION) throw new Error('Unbekannte Link-Version')
  const bpm = byte()
  if (bpm < 20 || bpm > 240) throw new Error('Ungültiges Tempo')
  const titleLen = byte()
  if (i + titleLen > bytes.length) throw new Error('Link ist abgeschnitten')
  const title = new TextDecoder().decode(bytes.subarray(i, i + titleLen)).trim() || 'Ohne Titel'
  i += titleLen
  const count = varint()
  if (count < 1 || count > MAX_NOTES) throw new Error('Ungültige Notenzahl')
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
      throw new Error('Ungültige Note')
    }
    const hand = pitch & HAND_BIT ? 'L' : vel & HAND_BIT ? 'R' : undefined
    notes.push({ midi, beat: tick / TICKS, dur: dur / TICKS, velocity, ...(hand ? { hand } : {}) })
  }
  if (i !== bytes.length) throw new Error('Ungültiger Link')
  return { title: title.slice(0, 80), bpm, notes }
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

export async function decodePiece(code: string): Promise<SharePiece> {
  if (code.length < 2 || code.length > MAX_CODE) throw new Error('Ungültiger Link')
  const kind = code[0]
  const body = fromBase64Url(code.slice(1))
  if (kind === 'r') return decodePieceBytes(body)
  if (kind === 'z') {
    if (typeof DecompressionStream === 'undefined') throw new Error('Dieser Browser kann den Link nicht öffnen')
    let raw: Uint8Array
    try {
      raw = await decompress(body)
    } catch {
      throw new Error('Ungültiger Link')
    }
    return decodePieceBytes(raw)
  }
  throw new Error('Ungültiger Link')
}
