// Nur die Teile der Workers-Laufzeit, die worker/ nutzt; der Rest der App läuft im Browser.

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void
}

interface HTMLRewriterElement {
  setAttribute(name: string, value: string): HTMLRewriterElement
  setInnerContent(content: string, options?: { html?: boolean }): HTMLRewriterElement
}

interface HTMLRewriterElementContentHandlers {
  element?(element: HTMLRewriterElement): void | Promise<void>
}

declare class HTMLRewriter {
  on(selector: string, handlers: HTMLRewriterElementContentHandlers): HTMLRewriter
  transform(response: Response): Response
}

declare module '*.woff2' {
  const data: ArrayBuffer
  export default data
}

declare module '@takumi-rs/wasm/takumi_wasm_bg.wasm' {
  const module: WebAssembly.Module
  export default module
}
