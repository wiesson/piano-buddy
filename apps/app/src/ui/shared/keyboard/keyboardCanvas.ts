import { isBlack } from '@piano/core/music/notes'
import { displayNoteName, displayNoteLabel } from '@piano/core/i18n/noteNames'

/** Abend: Lack und Elfenbein */
export const DARK = {
  lane: '#2b201c',
  laneLine: 'rgba(243,235,221,0.06)',
  barLine: 'rgba(243,235,221,0.14)',
  keyBed: '#120c0a',
  ivory: '#f3ebdd',
  ivoryShade: '#d9cdb8',
  ebony: '#1a1210',
  // gedrückt: weiße Tasten etwas dunkler, schwarze etwas heller
  ivoryPressed: '#ddd0bb',
  ebonyPressed: '#3a2d28',
  felt: '#8e2f2b',
  wrong: '#e0533f',
  hit: '#5fbf7e',
  onHit: '#1d1512',
  L: '#4f9db5',
  R: '#d3a04d',
  // Schrift auf den Blöcken der linken und rechten Hand
  onL: '#241a17',
  onR: '#241a17',
  // Tasten außerhalb des Stücks: leicht grau
  dimIvory: '#d4c9b8',
  dimEbony: '#3a2f2b',
  dimLane: 'rgba(16, 11, 9, 0.38)',
}

/** Tag: Papier, Petrol und Senf wie in den Gouache-Illustrationen */
export const PAPER: typeof DARK = {
  lane: '#f6eedf',
  laneLine: 'rgba(43,36,32,0.06)',
  barLine: 'rgba(43,36,32,0.14)',
  keyBed: '#cfbfa5',
  ivory: '#fffcf6',
  ivoryShade: '#eadfcc',
  ebony: '#2b2420',
  ivoryPressed: '#ece0cc',
  ebonyPressed: '#4c4038',
  felt: '#d0603f',
  wrong: '#c2412d',
  hit: '#3c9a5b',
  onHit: '#fffcf6',
  L: '#2f6f7a',
  R: '#d9a441',
  onL: '#fffcf6',
  onR: '#2b2420',
  dimIvory: '#e9e0d1',
  dimEbony: '#8b7e71',
  dimLane: 'rgba(120, 100, 80, 0.10)',
}

export type Palette = typeof DARK

export interface KeyLayout {
  lo: number
  hi: number
  /** Tonumfang des Stücks plus eine Taste Luft; alles außerhalb wird leicht grau gezeigt */
  coreLo: number
  coreHi: number
  whites: number[]
  keyW: number
  /** Index der weißen Taste am linken Rand (fortlaufend über die ganze Klaviatur, auch krumm) */
  start: number
}

/** Fortlaufender Index der weißen Tasten (C-1 = 0) und zurück: die Spur der Kamera */
const WHITE_OF = [0, -1, 1, -1, 2, 3, -1, 4, -1, 5, -1, 6]
const WHITE_SEMIS = [0, 2, 4, 5, 7, 9, 11]
export const whiteIndex = (m: number) => Math.floor(m / 12) * 7 + WHITE_OF[m % 12]
export const whiteAt = (i: number) => Math.floor(i / 7) * 12 + WHITE_SEMIS[((i % 7) + 7) % 7]

/**
 * Höhe der Klaviatur: hängt nur von der Fensterhöhe ab, nicht vom Platz der Ansicht. So steht sie
 * in allen Ansichten (fallend, beides, Noten) und bei jeder Hand gleich groß an derselben Stelle.
 */
export function keyboardHeight() {
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight
  return Math.round(Math.max(90, Math.min(200, vh * 0.2)))
}

/** Filzstreifen über den Tasten */
export const FELT_H = 6

/** Anteil der Tastenhöhe, den die schwarzen Tasten einnehmen */
const BLACK_SHARE = 0.62

/** Fester Umfang von lo bis hi (beides weiße Tasten) über die ganze Breite, ohne graue Ränder */
export function rangeLayout(lo: number, hi: number, width: number): KeyLayout {
  const whites: number[] = []
  for (let m = lo; m <= hi; m++) if (!isBlack(m)) whites.push(m)
  return { lo, hi, coreLo: lo, coreHi: hi, whites, keyW: width / whites.length, start: whiteIndex(lo) }
}

/** x-Position und Breite einer Taste */
export function keyRect(l: KeyLayout, m: number) {
  if (!isBlack(m)) return { x: (whiteIndex(m) - l.start) * l.keyW, w: l.keyW, black: false }
  const w = l.keyW * 0.6
  return { x: (whiteIndex(m - 1) + 1 - l.start) * l.keyW - w / 2, w, black: true }
}

/** Die Tasten, die gezeichnet und bedienbar sind: schwarze nur zwischen zwei weißen */
export function playableKeys(l: KeyLayout): number[] {
  const keys: number[] = []
  for (let m = l.lo; m <= l.hi; m++) if (!isBlack(m) || (m > l.lo && m < l.hi)) keys.push(m)
  return keys
}

/** Welche Taste liegt unter dem Punkt? Schwarze zuerst, sie liegen oben drauf */
export function keyAt(l: KeyLayout, keyTop: number, keyH: number, x: number, y: number): number | undefined {
  if (y < keyTop) return undefined
  if (y < keyTop + keyH * BLACK_SHARE) {
    for (let m = l.lo + 1; m < l.hi; m++) {
      if (!isBlack(m)) continue
      const r = keyRect(l, m)
      if (x >= r.x && x <= r.x + r.w) return m
    }
  }
  const m = whiteAt(Math.floor(x / l.keyW + l.start))
  return m >= l.lo && m <= l.hi ? m : undefined
}

/** Zwei Hex-Farben mischen (t = 0: a, t = 1: b) */
export function mix(a: string, b: string, t: number) {
  const p = (h: string, i: number) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16)
  const c = [0, 1, 2].map((i) => Math.round(p(a, i) + (p(b, i) - p(a, i)) * t))
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`
}

/** Radius je Ecke: Zahl oder [oben links, oben rechts, unten rechts, unten links] */
export function roundRect(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number | [number, number, number, number],
) {
  g.beginPath()
  if (w <= 0 || h <= 0) return
  const max = Math.min(w / 2, h / 2)
  const radii = (typeof r === 'number' ? [r, r, r, r] : r).map((v) => Math.max(0, Math.min(v, max)))
  g.roundRect(x, y, w, h, radii)
}

/**
 * Maße einer Taste und ihrer Einlagen aus einer Quelle. Designregel der App: Liegt eine Fläche in
 * einer anderen, ist der Abstand an allen Seiten gleich und der innere Radius = äußerer Radius
 * minus Abstand. Dieselbe Einlage nutzen die fallenden Blöcke, damit sie passgenau landen.
 */
export function keyGeometry(width: number, black: boolean) {
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)))
  const radius = black ? clamp(width * 0.14, 3, 6) : clamp(width * 0.16, 6, 12)
  const inset = black ? clamp(width * 0.12, 2, 4) : clamp(width * 0.09, 3, 6)
  return { radius, inset, inner: Math.max(2, radius - inset) }
}

/** Leuchtet für eine Hand; `user` ist, wer selbst spielt, und trägt die Farbe der rechten Hand */
export type KeyHand = 'L' | 'R' | 'user'

/** Was eine Taste in diesem Bild zeigt */
export interface KeyLook {
  /** wie tief gedrückt: 1 = eben angeschlagen, 0 = oben */
  press: number
  hand?: KeyHand
  /** angeschlagen: die Hand-Einlage voll statt leicht durchscheinend */
  struck?: boolean
  /** abgehakt: grün, auch ohne Hand */
  done?: boolean
  flash?: { kind: 'hit' | 'wrong'; age: number }
  /** gerade per Mikrofon gehört: ein Punkt oben auf der Taste */
  heard?: boolean
}

export interface KeysFrame {
  l: KeyLayout
  W: number
  keyTop: number
  keyH: number
  C: Palette
  look: (midi: number) => KeyLook
  /** alle Notennamen statt nur der Cs und der leuchtenden Tasten */
  showNames: boolean
  /** Treffer kräftig grün statt weiß aufblitzen */
  green?: boolean
  /** Fehler nur als roter Rand in der Einlage */
  softWrong?: boolean
  /** kleinste Schrift der Namen; schmale Tasten (ganzer Umfang auf dem Telefon) bleiben lesbar */
  minLabel?: number
}

const FONT = '"Geist", system-ui, sans-serif'

/** Tastenbett und Tasten ab keyTop; den Filz darüber zeichnet, wer die Klaviatur einbettet */
export function drawKeys(g: CanvasRenderingContext2D, f: KeysFrame) {
  const { l, W, keyTop, keyH, C } = f
  const geoW = keyGeometry(l.keyW - 2, false)
  const geoB = keyGeometry(l.keyW * 0.6, true)

  // Tastenbett: dunkel in den Fugen zwischen den Tasten. Es endet, wo die Rundung der weißen
  // Tasten beginnt: Darunter scheint der Seitengrund durch, die runden Tastenenden stehen frei
  // statt auf einer harten Kante zur Leiste darunter.
  g.fillStyle = C.keyBed
  g.fillRect(0, keyTop, W, Math.max(0, keyH - geoW.radius))
  // ohne Bett jeden Frame leeren, sonst bliebe der Umriss einer eben gedrückten Taste stehen
  g.clearRect(0, keyTop + Math.max(0, keyH - geoW.radius), W, geoW.radius + 1)

  // Sichtbarer Elfenbein-Bereich unter den schwarzen Tasten: Die Einlage füllt ihn mit
  // gleichem Abstand nach oben (zur schwarzen Taste), zu den Seiten und nach unten.
  const blackH = keyH * BLACK_SHARE
  const whiteInlayH = Math.max(12, keyH - blackH - geoW.inset * 2)
  const labelSize = Math.max(f.minLabel ?? 0, Math.min(l.keyW * 0.42, 20, whiteInlayH * 0.56))
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  const drawKey = (m: number) => {
    const { x, w, black } = keyRect(l, m)
    const h = black ? blackH : keyH
    const kg = black ? geoB : geoW
    // Taste: oben eckig (verschwindet unter dem Filz), unten gerundet; weiße mit 1 px Fuge
    const kx = black ? x : x + 1
    const kw = black ? w : w - 2
    const look = f.look(m)
    // Drück-Optik: Die Taste sinkt beim Anschlag ein, die Vorderkante hebt sich und gibt
    // das dunkle Tastenbett frei; dazu wird sie dunkler (weiß) bzw. heller (schwarz)
    const pressed = look.press
    const sink = pressed * (black ? 2.5 : 4)
    const bottom = keyTop + h - sink
    const hand = look.hand === 'user' ? 'R' : look.hand
    const flash = look.flash
    const done = look.done
    const dim = m < l.coreLo || m > l.coreHi
    const base = black ? (dim ? C.dimEbony : C.ebony) : dim ? C.dimIvory : C.ivory
    g.fillStyle = pressed > 0 ? mix(base, black ? C.ebonyPressed : C.ivoryPressed, pressed) : base
    roundRect(g, kx, keyTop, kw, h - sink, [0, 0, kg.radius, kg.radius])
    g.fill()
    if (!black) {
      g.fillStyle = C.ivoryShade
      g.fillRect(kx, keyTop, kw, 3)
    }
    // Einlage: gleicher Abstand links, rechts, unten; Radius = Tastenradius − Abstand
    const ix = kx + kg.inset
    const iw = kw - kg.inset * 2
    const ih = black ? h * 0.42 : whiteInlayH
    const iy = bottom - kg.inset - ih
    if (done) {
      g.fillStyle = C.hit
      roundRect(g, ix, iy, iw, ih, kg.inner)
      g.fill()
    } else if (hand) {
      g.fillStyle = C[hand]
      g.globalAlpha = look.struck ? 1 : 0.85
      roundRect(g, ix, iy, iw, ih, kg.inner)
      g.fill()
      g.globalAlpha = 1
    }
    if (flash?.kind === 'wrong' && f.softWrong) {
      // Leise: nur ein roter Rand in der Einlage, kurz (nichts beschämt)
      g.strokeStyle = C.wrong
      g.lineWidth = 2.5
      g.globalAlpha = Math.max(0, 1 - flash.age / 500)
      roundRect(g, ix + 1.25, keyTop + kg.inset + 1.25, iw - 2.5, h - sink - kg.inset * 2 - 2.5, [0, 0, kg.inner, kg.inner])
      g.stroke()
      g.globalAlpha = 1
    } else if (flash) {
      // Rückmeldung füllt die ganze Taste innerhalb desselben Abstands
      const a = Math.max(0, 1 - flash.age / 900)
      const strong = f.green && flash.kind === 'hit'
      g.fillStyle = flash.kind === 'wrong' ? C.wrong : strong ? C.hit : 'rgba(255,255,255,0.9)'
      // Grün: 300 ms voll, dann ausblenden
      g.globalAlpha = strong
        ? 0.95 * Math.min(1, Math.max(0, 1 - (flash.age - 300) / 600))
        : a * (flash.kind === 'wrong' ? 0.85 : 0.5)
      // oben eckig wie die Taste (außen 0 → innen 0), unten Tastenradius − Abstand
      roundRect(g, ix, keyTop + kg.inset, iw, h - sink - kg.inset * 2, [0, 0, kg.inner, kg.inner])
      g.fill()
      g.globalAlpha = 1
    }
    if (look.heard) {
      g.fillStyle = black ? C.ivory : C.ebony
      g.globalAlpha = 0.5
      g.beginPath()
      g.arc(x + w / 2, keyTop + 12, 3.5, 0, Math.PI * 2)
      g.fill()
      g.globalAlpha = 1
    }
    // Namen: C immer zur Orientierung, alle anderen mit Schalter; immer mittig in der Einlage
    if (!black && (dim ? m % 12 === 0 : f.showNames || m % 12 === 0 || hand || done)) {
      g.font = `${hand || done ? 800 : 600} ${labelSize}px ${FONT}`
      // Kontrast auf Elfenbein: C etwa 7:1, übrige etwa 4,6:1; gedimmte Tasten bewusst schwächer
      g.fillStyle = done ? C.onHit : hand ? (hand === 'L' ? C.onL : C.onR) : dim ? '#a69a8a' : m % 12 === 0 ? '#4f4137' : '#6f6052'
      g.fillText(m % 12 === 0 ? displayNoteLabel(m) : displayNoteName(m), ix + iw / 2, iy + ih / 2 + 1)
    }
  }
  for (let m = l.lo; m <= l.hi; m++) if (!isBlack(m)) drawKey(m)
  for (let m = l.lo; m <= l.hi; m++) if (isBlack(m) && m > l.lo && m < l.hi) drawKey(m)
}
