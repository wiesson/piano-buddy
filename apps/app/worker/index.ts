/**
 * Läuft nur für /app/piano, /app/s/*, /app/og/* und /app/api/* (run_worker_first), alles andere
 * liefert Cloudflare direkt aus den Dateien. Ein geteiltes Stück (/app/piano?s=<code> oder der
 * Kurzlink /app/s/<id>) bekommt eigene Metatags und ein eigenes Vorschaubild, damit X und LinkedIn
 * Titel und Autor zeigen. Kaputte Codes und unbekannte IDs fallen auf die allgemeine Karte.
 */
import { decodePiece, type SharePiece } from '@piano/core/music/pianoShare'
import { clockLabel, pieceSeconds, renderCard } from './card'
import { API_PREFIX, fetchSharedPiece, handleHitsApi, type HitsEnv } from './hits'
import { getRenderer } from './takumi'

interface Env extends HitsEnv {
  ASSETS: { fetch(request: Request): Promise<Response> }
}

const OG_PREFIX = '/app/og/'
const SHORT_PREFIX = '/app/s/'
const CODE = /^[A-Za-z0-9_-]{2,16384}$/

async function sharedPiece(code: string | null): Promise<SharePiece | undefined> {
  if (!code || !CODE.test(code)) return undefined
  try {
    return await decodePiece(code)
  } catch {
    return undefined
  }
}

function asset(env: Env, url: URL, path: string): Promise<Response> {
  return env.ASSETS.fetch(new Request(new URL(path, url)))
}

const setContent = (value: string): HTMLRewriterElementContentHandlers => ({
  element(el) {
    el.setAttribute('content', value)
  },
})

/** „ChatGPT for @wiesson“, „by ChatGPT“, „for @wiesson“; ohne beides bleibt es bei der Marke. */
function byline(piece: SharePiece): string {
  const handle = piece.handle ? `@${piece.handle}` : ''
  if (piece.model && handle) return `${piece.model} for ${handle}`
  if (piece.model) return `by ${piece.model}`
  if (handle) return `for ${handle}`
  return 'Piano Buddy'
}

/** Kurzlink: das Stück aus Convex, dekodiert aus seinem gespeicherten Code */
async function shortPiece(env: Env, id: string): Promise<SharePiece | undefined> {
  const stored = await fetchSharedPiece(env, id)
  return stored ? sharedPiece(stored.code) : undefined
}

async function pianoPage(env: Env, url: URL): Promise<Response> {
  const page = await asset(env, url, '/app/piano')
  const origin = `https://${url.host}`
  const shortId = url.pathname.startsWith(SHORT_PREFIX) ? url.pathname.slice(SHORT_PREFIX.length) : undefined
  const code = url.searchParams.get('s')
  const piece = shortId ? await shortPiece(env, shortId) : await sharedPiece(code)
  if (!piece || !page.ok) return page

  const pageUrl = shortId ? `${origin}${SHORT_PREFIX}${shortId}` : `${origin}/app/piano?s=${code}`
  const image = shortId ? `${origin}${OG_PREFIX}s/${shortId}.jpg` : `${origin}${OG_PREFIX}${code}.jpg`
  const forHandle = piece.handle ? ` for @${piece.handle}` : ''
  const title = `${piece.title} · ${byline(piece)}`
  const description = `${piece.model ?? 'An AI'} composed this piece${forHandle}: ${clockLabel(pieceSeconds(piece))} at ${piece.bpm} BPM. Tap to listen, then let your own AI play.`
  const alt = `“${piece.title}”, a piano piece composed by ${piece.model ?? 'AI'}${forHandle} on Piano Buddy`

  const rewritten = new HTMLRewriter()
    .on('title', {
      element(el) {
        el.setInnerContent(title)
      },
    })
    // Geteilte Stücke sind Varianten derselben Seite: nicht indexieren, kanonisch bleibt /app/piano
    .on('meta[name="robots"]', setContent('noindex, follow'))
    .on('meta[name="description"]', setContent(description))
    .on('meta[property="og:url"]', setContent(pageUrl))
    .on('meta[property="og:title"]', setContent(title))
    .on('meta[name="twitter:title"]', setContent(title))
    .on('meta[property="og:description"]', setContent(description))
    .on('meta[name="twitter:description"]', setContent(description))
    .on('meta[property="og:image"]', setContent(image))
    .on('meta[name="twitter:image"]', setContent(image))
    .on('meta[property="og:image:alt"]', setContent(alt))
    .transform(page)

  const headers = new Headers(rewritten.headers)
  headers.delete('ETag')
  headers.set('Cache-Control', 'public, max-age=300')
  return new Response(rewritten.body, { status: 200, headers })
}

async function ogImage(env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  const fallback = () => asset(env, url, '/app/og-piano.jpg')
  const rest = url.pathname.slice(OG_PREFIX.length)
  const short = /^s\/([a-z2-9]{6})\.jpg$/.exec(rest)
  const match = short ?? /^([A-Za-z0-9_-]+)\.jpg$/.exec(rest)
  if (!match) return fallback()

  const cache = (caches as unknown as { default: Cache }).default
  const key = new Request(url.toString())
  const hit = await cache.match(key)
  if (hit) return hit

  const piece = short ? await shortPiece(env, match[1]) : await sharedPiece(match[1])
  if (!piece) return fallback()
  let jpg: Uint8Array
  try {
    jpg = await renderCard(await getRenderer(), piece)
  } catch (error) {
    console.error('og card failed', error)
    return fallback()
  }
  // Der Code bestimmt das Bild vollständig: Es ändert sich nie. Ein Kurzlink kann ausgeblendet werden.
  const response = new Response(jpg as BodyInit, {
    headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': short ? 'public, max-age=86400' : 'public, max-age=31536000, immutable' },
  })
  ctx.waitUntil(cache.put(key, response.clone()))
  return response
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname.startsWith(API_PREFIX)) return handleHitsApi(request, env)
    if (request.method === 'GET' || request.method === 'HEAD') {
      if (url.pathname === '/app/piano' || url.pathname.startsWith(SHORT_PREFIX)) return pianoPage(env, url)
      if (url.pathname.startsWith(OG_PREFIX)) return ogImage(env, url, ctx)
    }
    return env.ASSETS.fetch(request)
  },
}
