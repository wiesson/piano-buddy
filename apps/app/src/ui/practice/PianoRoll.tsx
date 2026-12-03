import { useEffect, useRef, useState } from 'react'
import { t } from '@piano/core/i18n'
import type { ScoreNote } from '@piano/core/music/lessons'
import { isBlack } from '@piano/core/music/notes'
import { displayNoteName, displayNoteLabel, spelledNoteName } from '@piano/core/i18n/noteNames'
import { spell } from '@piano/core/music/notation'
import { getVariant } from './variants'
import {
  DARK,
  FELT_H,
  PAPER,
  drawKeys,
  keyAt,
  keyGeometry,
  keyRect,
  keyboardHeight,
  roundRect,
  whiteAt,
  whiteIndex,
  type KeyLayout,
} from '../shared/keyboard/keyboardCanvas'
import { KeyButtons } from '../shared/keyboard/KeyButtons'

export interface RollView {
  notes: ScoreNote[]
  /** bestimmt den Tastaturausschnitt (ganzes Stück, damit er beim Handwechsel stehen bleibt) */
  rangeNotes: ScoreNote[]
  /** aktuelle Position in Schlägen */
  beat: number
  /** Töne des aktuellen Schritts */
  expected: ReadonlySet<number>
  /** bereits getroffene Töne des aktuellen Schritts */
  struck: ReadonlySet<number>
  /** kurze Rückmeldungen: getroffen / daneben */
  flashes: { midi: number; kind: 'hit' | 'wrong'; age: number }[]
  /** gerade per Mikrofon gehört */
  heard: number[]
  /** wie tief eine Taste gerade gedrückt ist: 1 = eben angeschlagen, 0 = oben */
  press: (midi: number) => number
  showNames: boolean
  showFingers: boolean
  /** Nur die Klaviatur, ohne fallende Noten (unter der Notenansicht) */
  keysOnly?: boolean
  /** Erwartete Tasten einfärben; aus, solange man in der Notenansicht selbst lesen soll */
  hint?: boolean
  /** Mitspiel-Modus: Wertung je Note (verpasst; zu früh losgelassen nach so vielen Schlägen) */
  judge?: (n: ScoreNote) => NoteLook | undefined
  /** Mitspiel-Modus: Töne, die über ihr Ende hinaus gehalten werden (Faden über der Taste) */
  overholds?: { midi: number; hand: 'L' | 'R'; beats: number; long: boolean }[]
  /** Kurze Hinweise direkt über der Taste („früh“, „spät“, „kurz“, „loslassen“) */
  tags?: { midi: number; text: string; age: number }[]
  /** Einzähler: welcher Schlag (1 bis 4) und wie weit er ist (0..1) */
  countIn?: { n: number; frac: number } | null
  /** Beim Spulen: Taktnummer an jedem Taktstrich, mit Deckkraft (blendet nach dem Loslassen aus) */
  barLabels?: { alpha: number; label: (beat: number) => string }
  /**
   * Warten, Variante B: Beginn des Schritts, der gerade spielbar ist. Gesetzt, leuchten seine
   * Tasten und Blöcke sofort, auch wenn die Bahn noch dorthin gleitet. Ohne: erst an der Linie.
   */
  stepStart?: number
  /** Rückmeldung (Varianten): Treffer weiß aufblitzen oder kräftig grün; Akkordtöne abhaken */
  feel?: { hit: 'soft' | 'green'; check: boolean; wrong: 'red' | 'soft' }
}

/** Ab so vielen Pixeln wird aus einem Tipp in die Bahn ein Spulen */
const SCRUB_SLOP = 8
/**
 * So lange nach dem letzten Mausrad-Ereignis gilt das Spulen als beendet. Das Nachschwingen des
 * Trackpads hat kurze Pausen und gehört noch zur Geste
 */
const WHEEL_END_MS = 300
/** Schwung nach dem Loslassen wie bei iOS: Geschwindigkeit aus den letzten 80 ms, Reibung je 16 ms */
const FLING_WINDOW_MS = 80
const FLING_FRICTION = 0.95
/** Über den Rand hinaus bremst der Schwung stark (das Gummiband zieht zurück) */
const FLING_EDGE_FRICTION = 0.75
/** Ab dieser Geschwindigkeit (px/ms) läuft die Bahn nach, darunter steht sie */
const FLING_MIN = 0.25
const FLING_STOP = 0.02

export interface NoteLook {
  missed?: boolean
  /** Zu früh losgelassen: so viele Schläge gehalten; der Rest des Balkens wird hohl */
  heldBeats?: number
}

/** So lange steht ein Hinweis über der Taste */
export const TAG_MS = 1100

/** Kamera-Fahrt beim Wechsel des Tastenausschnitts (Zeitkonstante; nach ~4τ angekommen) */
const CAMERA_TAU = 110

/** Breiter werden weiße Tasten nicht: auf breiten Bildschirmen kommen statt dessen Tasten dazu */
const MAX_KEY_W = 64
/**
 * Schmaler auch nicht: Wären die Tasten schmaler (iPhone hochkant, beide Hände, großer Umfang),
 * bittet die Übe-Seite, das Telefon quer zu halten. Die Klaviatur selbst zeigt immer den ganzen
 * Umfang der Stufe und steht fest; sie wandert nie mit (Designregel „nichts springt“).
 */
const MIN_KEY_W = 26

function layoutKeys(notes: ScoreNote[], width: number): KeyLayout {
  const minWhites = width < 640 ? 7 : 10
  let lo = notes.length ? Math.min(...notes.map((n) => n.midi)) : 60
  let hi = notes.length ? Math.max(...notes.map((n) => n.midi)) : 64
  // auf weiße Tasten erweitern, eine weiße Taste Luft
  const down = (m: number) => {
    m--
    while (isBlack(m)) m--
    return m
  }
  const up = (m: number) => {
    m++
    while (isBlack(m)) m++
    return m
  }
  lo = isBlack(lo) ? down(lo) : lo
  hi = isBlack(hi) ? up(hi) : hi
  lo = down(lo)
  hi = up(hi)
  // Hell bleibt nur der Tonumfang des Stücks (plus eine Taste Luft), nicht das erzwungene mittlere C
  const toWhiteDown = (m: number) => (isBlack(m) ? down(m) : m)
  const toWhiteUp = (m: number) => (isBlack(m) ? up(m) : m)
  const coreLo = notes.length ? down(toWhiteDown(Math.min(...notes.map((x) => x.midi)))) : lo
  const coreHi = notes.length ? up(toWhiteUp(Math.max(...notes.map((x) => x.midi)))) : hi
  // mindestens 10 weiße Tasten und keine breiter als MAX_KEY_W: abwechselnd nach unten und oben
  // auffüllen, innerhalb der 88 Tasten (A0 bis C8)
  const count = () => {
    let n = 0
    for (let m = lo; m <= hi; m++) if (!isBlack(m)) n++
    return n
  }
  let n = count()
  // abwechselnd links und rechts je eine weiße Taste, damit das Stück in der Mitte bleibt
  let left = 0
  let right = 0
  while ((n < minWhites || width / n > MAX_KEY_W) && (lo > 21 || hi < 108)) {
    if ((left <= right && lo > 21) || hi >= 108) {
      lo = down(lo)
      left++
    } else {
      hi = up(hi)
      right++
    }
    n = count()
  }
  const whites: number[] = []
  for (let m = lo; m <= hi; m++) if (!isBlack(m)) whites.push(m)
  return { lo, hi, coreLo, coreHi, whites, keyW: width / whites.length, start: whiteIndex(lo) }
}

/** Wären die Tasten auf dieser Breite zu schmal (schmaler Bildschirm, großer Umfang)? */
export function crampedKeys(notes: ScoreNote[], width: number) {
  return width < 640 && notes.length > 0 && layoutKeys(notes, width).keyW < MIN_KEY_W
}

/** Ausschnitt einer Kamera-Stellung (linker Rand, Zahl der weißen Tasten) über dem Ziel-Layout */
function cameraLayout(target: KeyLayout, start: number, count: number, width: number): KeyLayout {
  const first = Math.max(whiteIndex(21), Math.floor(start))
  const last = Math.min(whiteIndex(108), Math.ceil(start + count) - 1)
  const whites: number[] = []
  for (let i = first; i <= last; i++) whites.push(whiteAt(i))
  return {
    ...target,
    lo: whites[0],
    hi: whites[whites.length - 1],
    whites,
    keyW: width / count,
    start,
  }
}

/** Fallende Noten über einer Tastatur, gezeichnet in einem Canvas. Tippen auf Tasten spielt sie. */
export function PianoRoll({
  view,
  beatsPerBar,
  onKey,
  expected,
  paper = false,
  onLaneTap,
  onScrub,
}: {
  view: () => RollView
  beatsPerBar: number
  onKey: (midi: number) => (() => void) | void
  /** Tipp in die Bahn (über der Klaviatur): Mitspielen anhalten oder fortsetzen */
  onLaneTap?: () => void
  /**
   * Spulen: Ziehen in der Bahn, Mausrad oder Trackpad. `beats` ist der Weg seit dem Beginn in
   * Schlägen; positiv heißt vorwärts im Stück (die Noten wandern nach unten, wie beim Spielen).
   */
  /** Gibt bei 'move' true zurück, wenn die Stelle über Anfang oder Ende hinaus liegt (Gummiband) */
  onScrub?: (phase: 'start' | 'move' | 'end', beats: number) => boolean | void
  /** Töne des aktuellen Schritts, für Screenreader („als Nächstes“) und den ersten Fokus */
  expected: number[]
  /** helles Papier statt Lack */
  paper?: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const layoutRef = useRef<{ l: KeyLayout; keyTop: number; keyH: number; pxPerBeat: number } | null>(null)
  const onScrubRef = useRef(onScrub)
  onScrubRef.current = onScrub
  // Gleiche Lage wie die Zeichnung, als React-Zustand für die zugänglichen Tasten-Knöpfe
  const [keysLayout, setKeysLayout] = useState<{ l: KeyLayout; keyTop: number; keyH: number } | null>(null)
  const layoutSig = useRef('')
  // Kamera: weicher Übergang, wenn der Ausschnitt wechselt (andere Hand, anderes Stück)
  const camera = useRef<{ start: number; count: number; w: number; t: number } | null>(null)

  useEffect(() => {
    const el = canvas.current!
    const g = el.getContext('2d')!
    let raf = 0
    const font = '"Geist", system-ui, sans-serif'

    const C = paper ? PAPER : DARK
    const draw = () => {
      raf = requestAnimationFrame(draw)
      const dpr = window.devicePixelRatio || 1
      const W = el.clientWidth
      const H = el.clientHeight
      if (W < 20 || H < 20) return
      if (el.width !== Math.round(W * dpr) || el.height !== Math.round(H * dpr)) {
        el.width = Math.round(W * dpr)
        el.height = Math.round(H * dpr)
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      const v = view()
      // Schmal (hochkant am Telefon): nur der Tonumfang der geübten Hand, damit Tasten und
      // Schrift auf Armlänge lesbar bleiben; breit: das ganze Stück, damit nichts springt
      const target = layoutKeys(W < 640 ? v.notes : v.rangeNotes, W)
      const now = performance.now()
      const cam = camera.current
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      if (!cam || cam.w !== W || reduced) {
        camera.current = { start: target.start, count: target.whites.length, w: W, t: now }
      } else {
        const k = 1 - Math.exp(-Math.min(64, now - cam.t) / CAMERA_TAU)
        cam.start += (target.start - cam.start) * k
        cam.count += (target.whites.length - cam.count) * k
        cam.t = now
        if (Math.abs(cam.start - target.start) < 0.004 && Math.abs(cam.count - target.whites.length) < 0.004) {
          cam.start = target.start
          cam.count = target.whites.length
        }
      }
      const c = camera.current!
      const l = cameraLayout(target, c.start, c.count, W)
      const feltH = FELT_H
      const keyH = Math.min(keyboardHeight(), H - feltH)
      const keyTop = H - keyH
      const laneBottom = keyTop - feltH
      const pxPerBeat = Math.max(46, laneBottom / 4.8)
      layoutRef.current = { l, keyTop, keyH, pxPerBeat }
      // Für die zugänglichen Knöpfe zählt das Ziel; sie sind unsichtbar und stehen gleich dort
      const sig = `${W}x${H}:${target.lo}-${target.hi}:${target.coreLo}-${target.coreHi}:${keyH}`
      if (sig !== layoutSig.current) {
        layoutSig.current = sig
        setKeysLayout({ l: target, keyTop, keyH })
      }

      // „jetzt“ ist eine Note, deren Zeitspanne die aktuelle Position enthält
      const sounding = (n: ScoreNote) => n.start <= v.beat + 1e-6 && v.beat < n.start + n.dur - 1e-6
      // Variante B: Der spielbare Schritt ist „jetzt“, egal wo die Bahn gerade steht
      const current = (n: ScoreNote) => (v.stepStart !== undefined ? Math.abs(n.start - v.stepStart) < 1e-6 : sounding(n))
      const green = v.feel?.hit === 'green'
      const check = !!v.feel?.check
      const geoW = keyGeometry(l.keyW - 2, false)
      const geoB = keyGeometry(l.keyW * 0.6, true)

      // Bahn; außerhalb des Tonumfangs des Stücks leicht abgedunkelt. Nur Klaviatur (unter den
      // Noten): die Bahn bleibt leer, der Seitengrund scheint durch
      g.clearRect(0, 0, W, laneBottom)
      if (!v.keysOnly) {
      g.fillStyle = C.lane
      g.fillRect(0, 0, W, laneBottom)
      const coreX0 = keyRect(l, l.coreLo).x
      const coreR = keyRect(l, l.coreHi)
      const coreX1 = coreR.x + coreR.w
      g.fillStyle = C.dimLane
      if (coreX0 > 0) g.fillRect(0, 0, coreX0, laneBottom)
      if (coreX1 < W) g.fillRect(coreX1, 0, W - coreX1, laneBottom)
      for (const m of l.whites) {
        if (m % 12 === 0 || m % 12 === 5) {
          const { x } = keyRect(l, m)
          g.fillStyle = C.laneLine
          g.fillRect(Math.round(x), 0, 1, laneBottom)
        }
      }

      const yOf = (beat: number) => laneBottom - (beat - v.beat) * pxPerBeat

      // Taktstriche
      const firstBar = Math.floor(v.beat / beatsPerBar) * beatsPerBar
      for (let b = firstBar; yOf(b) > -10; b += beatsPerBar) {
        const y = yOf(b)
        if (y > laneBottom) continue
        g.fillStyle = C.barLine
        g.fillRect(0, Math.round(y), W, 1)
        // Spulen: Taktnummer links über dem Strich, im Ruhezustand dezent sichtbar und beim Spulen kräftig
        if (v.barLabels && b >= 0) {
          g.globalAlpha = Math.max(0.28, v.barLabels.alpha)
          g.fillStyle = paper ? '#5c4d42' : '#c9bba6'
          g.font = `600 12px "Geist Mono", ui-monospace, monospace`
          g.textAlign = 'left'
          g.textBaseline = 'bottom'
          g.fillText(v.barLabels.label(b), 10, Math.round(y) - 4)
          g.globalAlpha = 1
        }
      }

      // Notenblöcke; „jetzt“ ist eine Note, deren Zeitspanne die aktuelle Position enthält
      g.textAlign = 'center'
      g.textBaseline = 'middle'
      for (const n of v.notes) {
        const top = yOf(n.start + n.dur)
        const bottom = yOf(n.start)
        if (bottom < -20 || top > laneBottom + 400) continue
        const { x, w, black } = keyRect(l, n.midi)
        const kg = black ? geoB : geoW
        // weiße Tasten beginnen 1 px eingerückt (Fuge), die Einlage kommt dazu
        const pad = (black ? 0 : 1) + kg.inset
        const isNow = v.expected.has(n.midi) && current(n)
        const past = n.start < v.beat - 1e-6
        const color = C[n.hand]
        const look = v.judge?.(n)
        g.globalAlpha = look?.missed ? 0.22 : past && !isNow ? 0.18 : isNow ? 1 : 0.78
        const bx = x + pad
        const bw = w - pad * 2
        const by = Math.max(top + 2, -20)
        const bh = Math.min(bottom, laneBottom + 400) - by - 2
        if (isNow && !look?.missed) {
          g.shadowColor = color
          g.shadowBlur = 18
        }
        g.fillStyle = color
        if (look?.heldBeats !== undefined && look.heldBeats < n.dur) {
          // Zu früh losgelassen: gespielter Teil voll, der Rest nur als gestrichelter Umriss
          const cut = Math.max(by, Math.min(bottom, yOf(n.start + look.heldBeats)))
          g.save()
          g.beginPath()
          g.rect(bx - 2, cut, bw + 4, bottom - cut + 2)
          g.clip()
          roundRect(g, bx, by, bw, bh, kg.inner)
          g.fill()
          g.restore()
          g.save()
          g.beginPath()
          g.rect(bx - 2, by - 2, bw + 4, cut - by + 2)
          g.clip()
          g.shadowBlur = 0
          g.strokeStyle = color
          g.lineWidth = 1.5
          g.setLineDash([4, 3])
          roundRect(g, bx + 0.75, by + 0.75, bw - 1.5, bh - 1.5, Math.max(0, kg.inner - 0.75))
          g.stroke()
          g.setLineDash([])
          g.restore()
        } else {
          roundRect(g, bx, by, bw, bh, kg.inner)
          g.fill()
        }
        g.shadowBlur = 0
        if (isNow && v.struck.has(n.midi)) {
          // Abgehakt: grün (Variante B) bzw. heller
          g.fillStyle = check ? C.hit : 'rgba(255,255,255,0.35)'
          g.globalAlpha = check ? 0.8 : 1
          g.fill()
          g.globalAlpha = 1
        }
        // Beschriftung unten im Block: Notenname und Finger. Die Schrift richtet sich nach der
        // Blockhöhe, damit auch kurze Viertel ihren Fingersatz zeigen (quer am Telefon).
        const showFinger = v.showFingers && !!n.finger
        const both = v.showNames && showFinger
        const label = Math.min(bw * 0.5, 22, bh / (both ? 2.7 : 1.5))
        if (label >= 7 && (v.showNames || showFinger)) {
          const onColor = n.hand === 'L' ? C.onL : C.onR
          g.fillStyle = onColor
          let ly = by + bh - label * 0.85
          if (v.showNames) {
            g.font = `800 ${label}px ${font}`
            // wie in den Noten geschrieben (As in Des-Dur); ohne Schreibweise wie bisher mit Kreuz
            g.fillText(n.spelling ? spelledNoteName(spell(n)) : displayNoteName(n.midi), bx + bw / 2, ly)
            ly -= label * 1.15
          }
          if (showFinger) {
            g.font = `600 ${label * 0.78}px ${font}`
            g.globalAlpha *= 0.75
            g.beginPath()
            g.arc(bx + bw / 2, ly, label * 0.55, 0, Math.PI * 2)
            g.strokeStyle = onColor
            g.lineWidth = 1.5
            g.stroke()
            g.fillText(String(n.finger), bx + bw / 2, ly + 1)
          }
        }
        g.globalAlpha = 1
      }

      // Zu lang gehalten: ein dünner Faden steigt aus der Taste, solange der Ton über sein Ende
      // hinaus liegt; ab der Grenze in der Fehlerfarbe
      for (const o of v.overholds ?? []) {
        const { x, w } = keyRect(l, o.midi)
        const len = Math.min(o.beats * pxPerBeat, laneBottom * 0.4)
        g.globalAlpha = 0.65
        g.fillStyle = o.long ? C.wrong : C[o.hand]
        roundRect(g, x + w / 2 - 1.5, laneBottom - len, 3, len, 1.5)
        g.fill()
        g.globalAlpha = 1
      }

      // Einzähler: groß in der Bahn, jede Zahl verblasst über ihren Schlag
      if (v.countIn) {
        const { n, frac } = v.countIn
        g.globalAlpha = 1 - frac * 0.7
        g.fillStyle = paper ? '#2b2420' : '#f3ebdd'
        g.font = `400 ${Math.round(Math.min(72, laneBottom * 0.18) * (1 - frac * 0.12))}px "Geist Serif", Georgia, serif`
        g.fillText(String(n), W / 2, laneBottom * 0.4)
        g.globalAlpha = 1
      }
      }

      // Hinweise über der Taste: leise, steigen etwas und verblassen
      for (const tag of v.tags ?? []) {
        const { x, w } = keyRect(l, tag.midi)
        const a = tag.age / TAG_MS
        g.font = `700 12px ${font}`
        const tw = g.measureText(tag.text).width + 16
        const tx = Math.max(4, Math.min(W - tw - 4, x + w / 2 - tw / 2))
        const ty = laneBottom - 36 - a * 16
        g.globalAlpha = a < 0.7 ? 1 : Math.max(0, 1 - (a - 0.7) / 0.3)
        g.fillStyle = paper ? 'rgba(255,252,246,0.95)' : 'rgba(36,26,23,0.92)'
        roundRect(g, tx, ty, tw, 22, 11)
        g.fill()
        g.fillStyle = paper ? '#2b2420' : '#f3ebdd'
        g.fillText(tag.text, tx + tw / 2, ty + 11.5)
        g.globalAlpha = 1
      }

      // Filzstreifen über der Tastatur
      g.fillStyle = C.felt
      g.fillRect(0, laneBottom, W, feltH)

      // Tastatur
      // Der jüngste Blitz zählt: Falsch und gleich danach richtig zeigt den Treffer (STU-1285)
      const flashOf = (m: number) => {
        let best: RollView['flashes'][number] | undefined
        // Gleich alt (ein MIDI-Paket): der später eingetragene gewinnt
        for (const f of v.flashes) if (f.midi === m && (!best || f.age <= best.age)) best = f
        return best
      }
      const handOf = (m: number) =>
        v.hint === false ? undefined : v.notes.find((n) => n.midi === m && v.expected.has(m) && current(n))?.hand
      drawKeys(g, {
        l,
        W,
        keyTop,
        keyH,
        C,
        showNames: v.showNames,
        green,
        softWrong: v.feel?.wrong === 'soft',
        look: (m) => ({
          press: v.press(m),
          hand: handOf(m),
          struck: v.struck.has(m),
          // Abgehakt (Variante B): Getroffene Töne des Schritts bleiben grün, auch ohne Leuchthilfe
          done: check && v.struck.has(m) && v.expected.has(m),
          flash: flashOf(m),
          heard: v.heard.includes(m),
        }),
      })
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [view, beatsPerBar, paper])

  // Mausrad und Trackpad spulen. Eigener Listener, weil Reacts onWheel passiv ist und die Seite
  // sonst mitscrollen bzw. zurückwischen könnte
  useEffect(() => {
    const el = canvas.current!
    let acc = 0
    let active = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const onWheel = (e: WheelEvent) => {
      const scrub = onScrubRef.current
      const lr = layoutRef.current
      // Pinch-Zoom (ctrl) und seitliches Wischen gehören dem Browser
      if (!scrub || !lr || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      e.preventDefault()
      stopFling()
      const px = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * el.clientHeight : e.deltaY
      if (!active) {
        active = true
        acc = 0
        scrub('start', 0)
      }
      // Rad nach unten schiebt den Inhalt nach oben: zurück im Stück
      acc -= px
      scrub('move', acc / lr.pxPerBeat)
      clearTimeout(timer)
      timer = setTimeout(() => {
        active = false
        onScrubRef.current?.('end', acc / lr.pxPerBeat)
      }, getVariant().scrub === 'bar' ? 180 : WHEEL_END_MS)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', onWheel)
      clearTimeout(timer)
    }
  }, [])

  // Gehaltene Tasten je Finger: Loslassen beendet den Ton
  const held = useRef(new Map<number, () => void>())
  /** Finger oder Maus in der Bahn: erst ein Tipp, ab ein paar Pixeln Weg ein Spulen */
  const drag = useRef<{
    id: number
    y0: number
    active: boolean
    beats: number
    /** Letzte Positionen (Zeit, y) für den Schwung beim Loslassen */
    trail: { t: number; y: number }[]
    /** Dieser Finger hat eine auslaufende Bahn angehalten: kein Tipp */
    caught: boolean
  } | null>(null)
  /** Auslaufende Bahn nach einem Wisch */
  const fling = useRef<{ raf: number; px: number } | null>(null)
  /** Schwung anhalten; die Stelle gilt dort, wo die Bahn gerade steht */
  const stopFling = () => {
    const f = fling.current
    const lr = layoutRef.current
    if (!f) return false
    cancelAnimationFrame(f.raf)
    fling.current = null
    onScrubRef.current?.('end', lr ? f.px / lr.pxPerBeat : 0)
    return true
  }
  useEffect(() => () => void (fling.current && cancelAnimationFrame(fling.current.raf)), [])
  /** Nach dem Loslassen weiterlaufen lassen, bis die Reibung die Bahn anhält */
  const startFling = (px: number, v: number) => {
    let last = performance.now()
    const step = (now: number) => {
      const lr = layoutRef.current
      const f = fling.current
      if (!lr || !f) return
      const dt = Math.min(48, now - last)
      last = now
      f.px += v * dt
      const edge = onScrubRef.current?.('move', f.px / lr.pxPerBeat) === true
      v *= (edge ? FLING_EDGE_FRICTION : FLING_FRICTION) ** (dt / 16)
      if (Math.abs(v) < FLING_STOP) {
        fling.current = null
        onScrubRef.current?.('end', f.px / lr.pxPerBeat)
        return
      }
      f.raf = requestAnimationFrame(step)
    }
    fling.current = { raf: requestAnimationFrame(step), px }
  }
  const release = (e: React.PointerEvent<HTMLCanvasElement>) => {
    held.current.get(e.pointerId)?.()
    held.current.delete(e.pointerId)
  }
  const endDrag = (e: React.PointerEvent<HTMLCanvasElement>, tap: boolean) => {
    const d = drag.current
    const lr = layoutRef.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    if (d.active && lr) {
      // Schwung aus den letzten Millisekunden der Bewegung; wer anhält und dann loslässt, hat keinen
      const now = performance.now()
      const recent = d.trail.filter((p) => now - p.t <= FLING_WINDOW_MS)
      const first = recent[0]
      const lastP = recent[recent.length - 1]
      const v = first && lastP && lastP.t > first.t ? (lastP.y - first.y) / (lastP.t - first.t) : 0
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      if (tap && !reduced && getVariant().scrub === 'free' && Math.abs(v) >= FLING_MIN) startFling(d.beats * lr.pxPerBeat, v)
      else onScrubRef.current?.('end', d.beats)
    } else if (tap && !d.caught) onLaneTap?.()
  }
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const lr = layoutRef.current
    if (lr && !drag.current) {
      const y = e.clientY - e.currentTarget.getBoundingClientRect().top
      if (y < lr.keyTop) {
        // Läuft die Bahn noch aus, hält der Finger sie an (wie bei iOS), ohne zu tippen
        const caught = stopFling()
        drag.current = { id: e.pointerId, y0: e.clientY, active: false, beats: 0, trail: [{ t: performance.now(), y: e.clientY }], caught }
        e.currentTarget.setPointerCapture?.(e.pointerId)
        return
      }
    }
    const r = pressAt(e)
    if (r) held.current.set(e.pointerId, r)
  }
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current
    const lr = layoutRef.current
    if (!d || d.id !== e.pointerId || !lr || !onScrubRef.current) return
    const dy = e.clientY - d.y0
    d.trail.push({ t: performance.now(), y: e.clientY })
    if (d.trail.length > 12) d.trail.shift()
    if (!d.active) {
      if (Math.abs(dy) < SCRUB_SLOP) return
      d.active = true
      d.y0 = e.clientY
      onScrubRef.current('start', 0)
      return
    }
    // Finger nach unten zieht die Noten nach unten: vorwärts im Stück
    d.beats = dy / lr.pxPerBeat
    onScrubRef.current('move', d.beats)
  }
  const pressAt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const lr = layoutRef.current
    if (!lr) return
    const rect = e.currentTarget.getBoundingClientRect()
    const m = keyAt(lr.l, lr.keyTop, lr.keyH, e.clientX - rect.left, e.clientY - rect.top)
    if (m !== undefined) return onKey(m)
  }

  return (
    <div className="roll">
      <canvas
        ref={canvas}
        className="roll-canvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => (endDrag(e, true), release(e))}
        onPointerCancel={(e) => (endDrag(e, false), release(e))}
        onPointerLeave={release}
      />
      {keysLayout && (
        <KeyButtons
          l={keysLayout.l}
          keyTop={keysLayout.keyTop}
          keyH={keysLayout.keyH}
          label={t.practice.keyboard}
          home={expected[0] ?? keysLayout.l.whites.find((m) => m >= keysLayout.l.coreLo) ?? keysLayout.l.lo}
          describe={(m) => (expected.includes(m) ? `${displayNoteLabel(m)}, ${t.practice.upNext}` : displayNoteLabel(m))}
          onKey={onKey}
        />
      )}
    </div>
  )
}
