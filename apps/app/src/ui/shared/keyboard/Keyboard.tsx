import { useEffect, useMemo, useRef, useState } from 'react'
import { DARK, FELT_H, PAPER, drawKeys, keyAt, rangeLayout, type KeyHand } from './keyboardCanvas'
import { KeyButtons } from './KeyButtons'

/**
 * Die Klaviatur der Übe-Seite als eigenes Bedienelement: fester Umfang, gezeichnet im Canvas,
 * darüber unsichtbare Knöpfe für Tastatur und Screenreader. Leuchtende Tasten sind gedrückt und
 * tragen die Farbe ihrer Hand und ihren Namen. Sie füllt ihren Platz; die Höhe setzt das CSS.
 */
export function Keyboard({
  lo,
  hi,
  lit,
  label,
  home = 60,
  paper = false,
  className,
  onKey,
}: {
  /** tiefste und höchste Taste, beides weiße Tasten */
  lo: number
  hi: number
  lit: ReadonlyMap<number, KeyHand>
  label: string
  home?: number
  paper?: boolean
  className?: string
  /** Anschlag; die zurückgegebene Funktion lässt die Taste wieder los */
  onKey: (midi: number) => (() => void) | void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [fontsReady, setFontsReady] = useState(false)
  const layout = useMemo(() => (size ? rangeLayout(lo, hi, size.w) : null), [lo, hi, size])
  const keyH = size ? size.h - FELT_H : 0

  useEffect(() => {
    const el = canvas.current!
    const measure = () => {
      const w = el.clientWidth
      const h = el.clientHeight
      setSize((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Die Namen auf den Tasten stehen in Geist: erst neu zeichnen, wenn die Schrift da ist
  useEffect(() => {
    let live = true
    void document.fonts?.ready.then(() => live && setFontsReady(true))
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    const el = canvas.current!
    if (!size || !layout || size.w < 20 || size.h < 20) return
    const dpr = window.devicePixelRatio || 1
    if (el.width !== Math.round(size.w * dpr) || el.height !== Math.round(size.h * dpr)) {
      el.width = Math.round(size.w * dpr)
      el.height = Math.round(size.h * dpr)
    }
    const g = el.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const C = paper ? PAPER : DARK
    g.clearRect(0, 0, size.w, size.h)
    g.fillStyle = C.felt
    g.fillRect(0, 0, size.w, FELT_H)
    drawKeys(g, {
      l: layout,
      W: size.w,
      keyTop: FELT_H,
      keyH,
      C,
      showNames: false,
      minLabel: 9,
      look: (m) => {
        const hand = lit.get(m)
        return hand ? { press: 1, hand } : { press: 0 }
      },
    })
  }, [size, layout, keyH, lit, paper, fontsReady])

  // Je Finger die gehaltene Taste: Loslassen beendet den Ton
  const held = useRef(new Map<number, () => void>())
  const release = (pointerId: number) => {
    held.current.get(pointerId)?.()
    held.current.delete(pointerId)
  }
  useEffect(() => {
    const map = held.current
    return () => {
      for (const r of map.values()) r()
      map.clear()
    }
  }, [])

  return (
    <div className={className ? `keyboard ${className}` : 'keyboard'}>
      <canvas
        ref={canvas}
        className="keyboard-canvas"
        onPointerDown={(e) => {
          if (!layout || held.current.has(e.pointerId)) return
          e.preventDefault()
          const rect = e.currentTarget.getBoundingClientRect()
          const m = keyAt(layout, FELT_H, keyH, e.clientX - rect.left, e.clientY - rect.top)
          if (m === undefined) return
          const r = onKey(m)
          if (r) held.current.set(e.pointerId, r)
        }}
        onPointerUp={(e) => release(e.pointerId)}
        onPointerCancel={(e) => release(e.pointerId)}
        onPointerLeave={(e) => release(e.pointerId)}
      />
      {layout && <KeyButtons l={layout} keyTop={FELT_H} keyH={keyH} label={label} home={home} onKey={onKey} />}
    </div>
  )
}
