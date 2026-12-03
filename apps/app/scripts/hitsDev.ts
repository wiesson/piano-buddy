import type { Plugin } from 'vite'
import { loadEnv } from 'vite'

/**
 * Das Tor zum Song des Monats (worker/hits.ts) auch im Vite-Dev: /app/api/* läuft durch denselben
 * Code wie im Worker, gegen VITE_CONVEX_URL und HITS_SECRET aus .env.local.
 */
export function hitsDev(): Plugin {
  return {
    name: 'piano-hits-dev',
    apply: 'serve',
    configureServer(server) {
      const env = loadEnv(server.config.mode, server.config.envDir || process.cwd(), '')
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/app/api/')) return next()
        try {
          const { handleHitsApi } = (await server.ssrLoadModule('/worker/hits.ts')) as typeof import('../worker/hits')
          const chunks: Buffer[] = []
          for await (const c of req) chunks.push(c as Buffer)
          const headers = new Headers()
          for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v)
          // Wie bei Cloudflare: die Adresse der Verbindung, nicht was der Browser behauptet
          headers.set('CF-Connecting-IP', (req.socket.remoteAddress ?? '127.0.0.1').replace(/^::ffff:/, ''))
          const request = new Request(`http://${req.headers.host}${req.url}`, {
            method: req.method,
            headers,
            body: req.method === 'POST' ? Buffer.concat(chunks) : undefined,
          })
          const response = await handleHitsApi(request, {
            CONVEX_URL: env.VITE_CONVEX_URL,
            HITS_SECRET: env.HITS_SECRET,
            HITS_IP_SALT: 'dev',
          })
          res.statusCode = response.status
          response.headers.forEach((v, k) => res.setHeader(k, v))
          res.end(Buffer.from(await response.arrayBuffer()))
        } catch (error) {
          next(error)
        }
      })
    },
  }
}
