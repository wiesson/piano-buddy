import { deviceHash } from '@piano/core/music/hits'
import { t } from '@piano/core/i18n'
import { store } from '@piano/core/sync/store'

/**
 * Teilen, einreichen und +1 laufen über das Tor im App-Worker (/app/api/*). In der iOS-App (capacitor://)
 * gibt es das Tor nicht: Dort bleibt es beim langen Link, und einreichen geht nur im Web.
 */
export const hitsAvailable = () =>
  typeof window !== 'undefined' && window.location.protocol.startsWith('http') && Boolean(import.meta.env.VITE_CONVEX_URL)

const JOIN_KEY = 'piano.hits.join'

/** Schalter „Beim Song des Monats mitmachen“: an, bis die Person ihn ausschaltet. Gilt auch für Agenten. */
// Ohne localStorage (privater Modus, gesperrt) gilt der Schalter bis zum Neuladen
let joinMemory: boolean | undefined

export function readJoin(): boolean {
  if (joinMemory !== undefined) return joinMemory
  try {
    return localStorage.getItem(JOIN_KEY) !== '0'
  } catch {
    return joinMemory ?? true
  }
}

export function writeJoin(on: boolean) {
  joinMemory = on
  try {
    localStorage.setItem(JOIN_KEY, on ? '1' : '0')
  } catch {
    // bleibt in joinMemory
  }
}

let hashed: { token: string; hash: Promise<string> } | undefined
/** Hash des Geräteschlüssels, wie ihn Worker und Convex sehen */
export function myDevice(): Promise<string> {
  const token = store.device().token
  if (hashed?.token !== token) hashed = { token, hash: deviceHash(token) }
  return hashed.hash
}

export type HitsFailure = 'rate' | 'duplicate' | 'hidden' | 'closed' | 'unknown' | 'offline' | 'invalid' | 'own'

async function post<T>(action: string, body: Record<string, unknown>, timeoutMs = 6000): Promise<T | { ok: false; reason: HitsFailure }> {
  if (!hitsAvailable()) return { ok: false, reason: 'offline' }
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}api/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, device: await myDevice() }),
      signal: controller.signal,
    })
    if (res.status === 400) return { ok: false, reason: 'invalid' }
    if (!res.ok) return { ok: false, reason: 'offline' }
    return (await res.json()) as T
  } catch {
    return { ok: false, reason: 'offline' }
  } finally {
    window.clearTimeout(timer)
  }
}

export function shortUrl(id: string): string {
  return `${window.location.origin}${import.meta.env.BASE_URL}s/${id}`
}

// Gleicher Code, gleicher Kurzlink: einmal je Sitzung fragen. Schlüssel ist der rohe Code (encodePieceRaw).
const shortLinks = new Map<string, Promise<string | undefined>>()

/** Schon bekannter Kurzlink zu einem rohen Code, ohne zu warten */
const settled = new Map<string, string>()
export const cachedShort = (rawCode: string) => settled.get(rawCode)

/** Kurzlink für einen rohen Code; ohne Verbindung `undefined`, dann gilt der lange Link. */
export function shareShort(rawCode: string): Promise<string | undefined> {
  let pending = shortLinks.get(rawCode)
  if (!pending) {
    pending = post<{ ok: true; id: string }>('share', { code: rawCode }, 4000).then((r) => {
      if (!r.ok) {
        shortLinks.delete(rawCode)
        return undefined
      }
      const url = shortUrl(r.id)
      settled.set(rawCode, url)
      return url
    })
    shortLinks.set(rawCode, pending)
  }
  return pending
}

/** Auch ohne Eintrag (Tageslimit, schon von jemand anderem dabei) ist das Stück geteilt: dann kommt `url` trotzdem. */
export type SubmitResult =
  | { ok: true; id: string; url: string; month: string; already: boolean }
  | { ok: false; reason: HitsFailure; url?: string }

/** Teilt und stellt in den Song des Monats; merkt sich den Kurzlink wie shareShort. */
export async function submitCode(code: string): Promise<SubmitResult> {
  const r = await post<{ ok: true; id: string; month: string; already: boolean } | { ok: false; reason: HitsFailure; id?: string }>('submit', { code })
  const id = 'id' in r ? r.id : undefined
  const url = id ? shortUrl(id) : undefined
  if (url) {
    settled.set(code, url)
    shortLinks.set(code, Promise.resolve(url))
  }
  if (r.ok) return { ...r, url: url! }
  return { ok: false, reason: r.reason, ...(url ? { url } : {}) }
}

export function vote(entry: string) {
  return post<{ ok: true; votes: number; already: boolean }>('vote', { entry })
}

/** Text für Toast und Agent */
export function failureText(reason: HitsFailure): string {
  switch (reason) {
    case 'rate':
      return t.hits.rate
    case 'duplicate':
      return t.hits.duplicate
    case 'hidden':
    case 'invalid':
      return t.hits.hiddenPiece
    case 'closed':
      return t.hits.voteClosed
    case 'unknown':
      return t.hits.notFound
    case 'own':
      return t.hits.ownVote
    default:
      return t.hits.offline
  }
}

export const hitsPath = `${import.meta.env.BASE_URL}piano/hits`
