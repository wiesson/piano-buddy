import { cleanField, decodePiece, encodePieceBytes, encodePieceRaw, parseHandle, type SharePiece } from './pianoShare'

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

/** Gerät im Wettbewerb: nie derselbe Hash wie beim Sync, damit sich die beiden nicht verknüpfen lassen. */
export function deviceHash(token: string): Promise<string> {
  return sha256(`hits:${token}`)
}

export async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export const HEX_HASH = /^[0-9a-f]{64}$/

/**
 * Netz hinter einer IP, wie es die Grenzen zählen: IPv4 ganz, IPv6 nur das /64. Ein Anschluss bekommt
 * meist ein ganzes /64 und könnte sonst für jede Anfrage eine neue Adresse nehmen.
 * Nicht lesbar → `undefined`.
 */
export function ipNetwork(ip: string | null | undefined): string | undefined {
  const text = (ip ?? '').trim().toLowerCase()
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) return text
  if (!text.includes(':') || !/^[0-9a-f:.]+$/.test(text)) return undefined
  // IPv4 in IPv6 (::ffff:1.2.3.4) zählt wie IPv4
  const mapped = /^(?:0{0,4}:){0,5}ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text.replace(/^::/, '0:'))
  if (mapped) return mapped[1]
  if (text.includes('.') || (text.match(/::/g)?.length ?? 0) > 1) return undefined
  const [head, tail] = text.includes('::') ? text.split('::') : [text, undefined]
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const fill = tail === undefined ? 0 : 8 - left.length - right.length
  if (fill < 0) return undefined
  const groups = [...left, ...Array<string>(fill).fill('0'), ...right]
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return undefined
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`
}

/**
 * Darf ein Agent ein Stück einreichen? Nur, wenn die Person im Teilen-Dialog mitmacht; einen Handle
 * nur, wenn der Agent ihn ausdrücklich nennt (nie den gespeicherten der Person).
 */
export function agentEntry(join: boolean, xHandle: unknown): { ok: true; handle?: string } | { ok: false; reason: 'off' | 'handle' } {
  if (!join) return { ok: false, reason: 'off' }
  if (xHandle === undefined || xHandle === null || xHandle === '') return { ok: true }
  const handle = typeof xHandle === 'string' ? parseHandle(xHandle) : ''
  return handle ? { ok: true, handle } : { ok: false, reason: 'handle' }
}

/** Gerät für eingetragene Stücke von Arne: nie ein Hash, also nie ein Schlüssel, den ein Browser schicken kann */
export const SEED_DEVICE = 'seed'

type Notes = Pick<SharePiece, 'bpm' | 'notes'>

/**
 * Nur Tempo, Zeitpunkte, Töne und Längen, so gerundet wie im Link: Titel, Modell, Handle,
 * Lautstärke und Hand machen kein neues Stück.
 */
export function notesKey(piece: Notes): string {
  const bytes = encodePieceBytes({
    title: '',
    bpm: piece.bpm,
    notes: piece.notes.map((n) => ({ midi: n.midi, beat: n.beat, dur: n.dur, velocity: 64 })),
  })
  let out = ''
  for (const b of bytes) out += String.fromCharCode(b)
  return out
}

/**
 * Wer seinen eigenen Link öffnet, soll sein Stück behalten: Gibt es schon ein nicht importiertes
 * mit denselben Noten, gilt dieses, und der Link ersetzt nichts.
 */
export function ownTwin<T extends Notes & { imported?: boolean }>(library: T[], incoming: Notes): T | undefined {
  const key = notesKey(incoming)
  return library.find((p) => !p.imported && notesKey(p) === key)
}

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
  /** X-Handle ohne @, schon vom Decoder geprüft */
  handle?: string
}

/** Prüft einen Code, wie er aus dem Browser kommt. Wirft ShareError bei allem, was der Encoder nie schreibt. */
export async function prepareShare(rawCode: string): Promise<PreparedShare> {
  const piece: SharePiece = await decodePiece(rawCode)
  const code = encodePieceRaw(piece)
  const beats = piece.notes.reduce((end, n) => Math.max(end, n.beat + n.dur), 0)
  const model = cleanField(piece.model) || undefined
  const handle = piece.handle || undefined
  return {
    code,
    codeHash: await sha256(code),
    notesHash: await sha256(notesKey(piece)),
    title: piece.title,
    bpm: piece.bpm,
    noteCount: piece.notes.length,
    seconds: Math.round((beats * 60) / piece.bpm),
    ...(model ? { model } : {}),
    ...(handle ? { handle } : {}),
  }
}
