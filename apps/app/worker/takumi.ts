// Workers kompilieren kein WASM zur Laufzeit: Wrangler liefert die .wasm-Datei als fertiges Modul mit
import { Renderer, initSync } from '@takumi-rs/wasm'
import takumiWasm from '@takumi-rs/wasm/takumi_wasm_bg.wasm'
import geistMono from './fonts/GeistMono-Regular.woff2'
import geistSerif from './fonts/GeistSerif-Regular.woff2'

let renderer: Promise<Renderer> | undefined

/** Ein Renderer mit Schriften je Isolate; ein Fehler wird nicht gemerkt, der nächste Aufruf versucht es neu. */
export function getRenderer(): Promise<Renderer> {
  renderer ??= (async () => {
    initSync({ module: takumiWasm })
    const r = new Renderer()
    await r.registerFont({ name: 'Geist Serif', weight: 400, data: new Uint8Array(geistSerif) })
    await r.registerFont({ name: 'Geist Mono', weight: 400, data: new Uint8Array(geistMono) })
    return r
  })().catch((error: unknown) => {
    renderer = undefined
    throw error
  })
  return renderer
}
