/**
 * Das Tor vor Convex für den Song des Monats: teilen, einreichen, +1. Prüft den Code, hasht die IP
 * mit Salz und ruft Convex mit HITS_SECRET. Läuft im Worker und im Vite-Dev (scripts/hitsDev.ts).
 */
import { HEX_HASH, ipNetwork, prepareShare, sha256, type PreparedShare } from '@piano/core/music/hits'

export interface HitsEnv {
  CONVEX_URL?: string
  HITS_SECRET?: string
  HITS_IP_SALT?: string
}

export const API_PREFIX = '/app/api/'

export type SharedPiece = {
  id: string
  code: string
  title: string
  bpm: number
  seconds: number
  noteCount: number
  model?: string
  handle?: string
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

async function convex<T>(env: HitsEnv, kind: 'query' | 'mutation', path: string, args: Record<string, unknown>): Promise<T> {
  if (!env.CONVEX_URL) throw new Error('CONVEX_URL missing')
  const res = await fetch(`${env.CONVEX_URL.replace(/\/$/, '')}/api/${kind}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, args, format: 'json' }),
    // Hängt Convex, wartet weder die Vorschau für X noch der Besucher
    signal: AbortSignal.timeout(3000),
  })
  const body = (await res.json()) as { status: string; value?: T; errorMessage?: string }
  if (body.status !== 'success') throw new Error(body.errorMessage ?? `convex ${res.status}`)
  return body.value as T
}

/** Kurzlink-Stück für Metatags und Vorschaubild; `undefined`, wenn unbekannt oder Convex nicht antwortet. */
export async function fetchSharedPiece(env: HitsEnv, id: string): Promise<SharedPiece | undefined> {
  if (!/^[a-z2-9]{6}$/.test(id)) return undefined
  try {
    return (await convex<SharedPiece | null>(env, 'query', 'hits:piece', { id })) ?? undefined
  } catch (error) {
    console.error('hits piece', error)
    return undefined
  }
}

type Body = { code?: unknown; device?: unknown; entry?: unknown }

/** Gültige Anfragen sind wenige KB (ein Stück mit allen Noten ~17 KB); mehr wird gar nicht erst gelesen. */
const MAX_BODY = 64 * 1024

async function readBody(request: Request): Promise<Body | 'too large' | undefined> {
  const declared = Number(request.headers.get('Content-Length') ?? '0')
  if (declared > MAX_BODY) return 'too large'
  if (!request.body) return undefined
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY) {
      await reader.cancel()
      return 'too large'
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    bytes.set(c, at)
    at += c.byteLength
  }
  try {
    const body: unknown = JSON.parse(new TextDecoder().decode(bytes))
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Body) : undefined
  } catch {
    return undefined
  }
}

export async function handleHitsApi(request: Request, env: HitsEnv): Promise<Response> {
  const url = new URL(request.url)
  const action = url.pathname.slice(API_PREFIX.length)
  if (request.method !== 'POST' || !['share', 'submit', 'vote'].includes(action)) return json({ error: 'not found' }, 404)
  // Nur die eigene Seite: Ein fremdes Skript im Browser soll nicht im Namen der Besucher abstimmen
  const origin = request.headers.get('Origin')
  if (origin && origin !== url.origin) return json({ error: 'forbidden' }, 403)
  // Ohne Salz wären IP-Hashes zurückrechenbar: dann lieber gar nicht
  if (!env.HITS_SECRET || !env.CONVEX_URL || !env.HITS_IP_SALT) return json({ error: 'unavailable' }, 503)

  const body = await readBody(request)
  if (body === 'too large') return json({ error: 'too large' }, 413)
  if (!body) return json({ error: 'bad request' }, 400)
  const device = typeof body.device === 'string' ? body.device : ''
  if (!HEX_HASH.test(device)) return json({ error: 'bad request' }, 400)
  // Cloudflare setzt die Adresse immer; ohne sie gäbe es nur einen gemeinsamen Topf für alle
  const network = ipNetwork(request.headers.get('CF-Connecting-IP'))
  if (!network) return json({ error: 'bad request' }, 400)
  const ip = await sha256(`${env.HITS_IP_SALT}:${network}`)
  const gate = { secret: env.HITS_SECRET, device, ip }

  try {
    if (action === 'vote') {
      if (typeof body.entry !== 'string' || body.entry.length > 64) return json({ error: 'bad request' }, 400)
      return json(await convex(env, 'mutation', 'hits:vote', { ...gate, entry: body.entry }))
    }
    if (typeof body.code !== 'string') return json({ error: 'bad request' }, 400)
    let piece: PreparedShare
    try {
      piece = await prepareShare(body.code)
    } catch {
      return json({ error: 'invalid piece' }, 400)
    }
    return json(await convex(env, 'mutation', `hits:${action}`, { ...gate, piece }))
  } catch (error) {
    console.error('hits api', action, error)
    return json({ error: 'unavailable' }, 503)
  }
}
