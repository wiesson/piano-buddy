import { cleanField, decodePiece, encodePieceBytes, encodePieceRaw, type SharePiece } from './pianoShare'

/** Song des Monats: Monate zählen nach Berliner Zeit, wie Arne sie erlebt. */
export const HITS_TIME_ZONE = 'Europe/Berlin'

const MONTH = new Intl.DateTimeFormat('en-CA', { timeZone: HITS_TIME_ZONE, year: 'numeric', month: '2-digit' })

/** `2026-12`: der Wettbewerbsmonat zu einem Zeitpunkt */
export function monthKey(at: number | Date = Date.now()): string {
  const parts = MONTH.formatToParts(at)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}`
}

export const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/

/** Der Monat davor, für das Archiv: `2027-01` → `2026-12` */
export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
}

const HANDLE = /^[A-Za-z0-9_]{1,15}$/
// Pfade auf x.com, die kein Profil sind
const NOT_PROFILES = new Set(['i', 'home', 'intent', 'search', 'explore', 'settings', 'share', 'hashtag', 'messages', 'notifications', 'compose'])

/**
 * X-Handle aus dem, was Menschen und Agenten so eintippen: `@wiesson`, `＠wiesson`, `wiesson`,
 * `x.com/wiesson`, `https://twitter.com/wiesson?s=21`. Leer → `undefined`, nicht lesbar → `null`.
 */
export function parseXHandle(input: string | undefined): string | null | undefined {
  const text = cleanField(input).replace(/^[@＠]/, '')
  if (!text) return undefined
  const url = /^(?:https?:\/\/)?(?:(?:www|mobile)\.)?(?:x|twitter)\.com\/([^/?#\s]+)/i.exec(text)
  const handle = url ? url[1].replace(/^[@＠]/, '') : text
  if (!HANDLE.test(handle) || NOT_PROFILES.has(handle.toLowerCase())) return null
  return handle
}

/** Gerät im Wettbewerb: nie derselbe Hash wie beim Sync, damit sich die beiden nicht verknüpfen lassen. */
export function deviceHash(token: string): Promise<string> {
  return sha256(`hits:${token}`)
}

export async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export const HEX_HASH = /^[0-9a-f]{64}$/

export type PreparedShare = {
  /** Kanonischer, roher Code: dasselbe Stück ergibt immer denselben, egal welcher Browser komprimiert hat */
  code: string
  codeHash: string
  /** Nur Tempo, Zeitpunkte, Töne und Längen: ein neuer Titel oder andere Lautstärken machen kein neues Stück */
  notesHash: string
  title: string
  bpm: number
  noteCount: number
  seconds: number
  model?: string
  author?: string
  handle?: string
}

/** Prüft einen Code, wie er aus dem Browser kommt. Wirft ShareError bei allem, was der Encoder nie schreibt. */
export async function prepareShare(rawCode: string): Promise<PreparedShare> {
  const piece: SharePiece = await decodePiece(rawCode)
  const code = encodePieceRaw(piece)
  const bare = encodePieceBytes({
    title: '',
    bpm: piece.bpm,
    notes: piece.notes.map((n) => ({ midi: n.midi, beat: n.beat, dur: n.dur, velocity: 64 })),
  })
  const beats = piece.notes.reduce((end, n) => Math.max(end, n.beat + n.dur), 0)
  const model = cleanField(piece.model) || undefined
  const author = cleanField(piece.author) || undefined
  const handle = parseXHandle(author) ?? undefined
  return {
    code,
    codeHash: await sha256(code),
    notesHash: await sha256(String.fromCharCode(...bare)),
    title: piece.title,
    bpm: piece.bpm,
    noteCount: piece.notes.length,
    seconds: Math.round((beats * 60) / piece.bpm),
    ...(model ? { model } : {}),
    ...(author ? { author } : {}),
    ...(handle ? { handle } : {}),
  }
}
