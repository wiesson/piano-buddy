import { fromHtml } from '@takumi-rs/helpers/html'
import type { Renderer } from '@takumi-rs/wasm'
import type { SharePiece } from '@piano/core/music/pianoShare'

export const CARD_WIDTH = 1200
export const CARD_HEIGHT = 630

// Dieselbe Tastatur wie auf dem allgemeinen Vorschaubild (public/og-piano.jpg): C3 bis B5
const LO = 48
const HI = 83
const LIT_KEYS = 9

const C = {
  bg: '#241a17',
  bg2: '#2f231f',
  fg: '#f3ebdd',
  dim: '#b9ab98',
  gold: '#d3a04d',
  blue: '#4f9db5',
  felt: '#8e2f2b',
  dock: '#120c0a',
  white: '#f3ebdd',
  whiteOn: '#ddd0bb',
  black: '#1a1210',
  blackOn: '#3a2d28',
}

export function pieceSeconds(piece: SharePiece): number {
  const beats = piece.notes.reduce((end, n) => Math.max(end, n.beat + n.dur), 0)
  return (beats * 60) / piece.bpm
}

export function clockLabel(seconds: number): string {
  const s = Math.round(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

const isBlack = (midi: number) => [1, 3, 6, 8, 10].includes(midi % 12)

/** Die meistgespielten Töne, in den sichtbaren Bereich oktaviert, mit der Hand, die sie öfter spielt. */
export function litKeys(piece: SharePiece): Map<number, 'L' | 'R'> {
  const counts = new Map<number, { n: number; left: number }>()
  for (const note of piece.notes) {
    let midi = note.midi
    while (midi < LO) midi += 12
    while (midi > HI) midi -= 12
    const c = counts.get(midi) ?? { n: 0, left: 0 }
    c.n += 1
    if (note.hand === 'L' || (!note.hand && note.midi < 60)) c.left += 1
    counts.set(midi, c)
  }
  const top = [...counts.entries()].sort((a, b) => b[1].n - a[1].n || a[0] - b[0]).slice(0, LIT_KEYS)
  return new Map(top.map(([midi, c]) => [midi, c.left * 2 > c.n ? 'L' : 'R']))
}

// Mit Namenszeile darunter bleibt dem Titel etwas weniger Höhe
function titleSize(title: string, withHandle = false): number {
  const n = Array.from(title).length
  const size = n <= 14 ? 104 : n <= 24 ? 88 : n <= 36 ? 72 : n <= 56 ? 60 : 52
  return withHandle ? Math.round(size * 0.86) : size
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function keyboard(lit: Map<number, 'L' | 'R'>): string {
  const whites: number[] = []
  for (let m = LO; m <= HI; m++) if (!isBlack(m)) whites.push(m)
  const ww = CARD_WIDTH / whites.length
  const bw = ww * 0.62
  const inlay = (midi: number, height: string, radius: number) => {
    const hand = lit.get(midi)
    const color = hand === 'L' ? C.blue : hand === 'R' ? C.gold : 'transparent'
    return `<div style="width:100%;height:${height};border-radius:${radius}px;background:${color}"></div>`
  }
  const whiteKeys = whites
    .map((m) => {
      const on = lit.has(m)
      return `<div style="display:flex;align-items:flex-end;width:${ww}px;height:197px;padding:4px;background:${on ? C.whiteOn : C.white};border-left:1px solid ${C.dock};border-right:1px solid ${C.dock};border-radius:0 0 9px 9px">${inlay(m, '30%', 6)}</div>`
    })
    .join('')
  const blackKeys = []
  for (let m = LO; m <= HI; m++) {
    if (!isBlack(m)) continue
    const left = (whites.indexOf(m - 1) + 1) * ww - bw / 2
    const on = lit.has(m)
    blackKeys.push(
      `<div style="position:absolute;top:0;left:${left}px;width:${bw}px;height:120px;display:flex;align-items:flex-end;padding:4px;background:${on ? C.blackOn : C.black};border-radius:0 0 6px 6px">${inlay(m, '40%', 4)}</div>`,
    )
  }
  return `<div style="position:absolute;left:0;bottom:0;width:${CARD_WIDTH}px;height:214px;display:flex;flex-direction:column;background:${C.dock}">
  <div style="width:100%;height:7px;background:${C.felt}"></div>
  <div style="position:relative;display:flex;width:100%;height:207px">${whiteKeys}${blackKeys.join('')}</div>
</div>`
}

export function cardHtml(piece: SharePiece): string {
  const facts = `${clockLabel(pieceSeconds(piece))} · ${piece.bpm} BPM · ${piece.notes.length} notes`
  return `<div style="position:relative;display:flex;width:${CARD_WIDTH}px;height:${CARD_HEIGHT}px;background:${C.bg};color:${C.fg}">
  <div style="position:absolute;left:72px;right:72px;top:56px;display:flex;justify-content:space-between;align-items:center;font-family:'Geist Mono';font-size:22px;color:${C.dim}">
    <div style="display:flex;align-items:center;gap:14px"><div style="width:14px;height:14px;border-radius:999px;background:${C.gold}"></div>Piano Buddy</div>
    <div style="display:flex;font-size:18px;padding:7px 16px;border-radius:999px;background:${C.bg2};color:${C.fg}">Composed by ${esc(piece.model ?? 'AI')}</div>
  </div>
  <div style="position:absolute;left:72px;top:122px;width:1056px;height:220px;display:flex;flex-direction:column;justify-content:center;gap:16px">
    <div style="font-family:'Geist Serif';font-size:${titleSize(piece.title, Boolean(piece.handle))}px;line-height:1.05;letter-spacing:-0.02em">${esc(piece.title)}</div>
    ${piece.handle ? `<div style="font-family:'Geist Mono';font-size:26px;color:${C.dim}">for @${esc(piece.handle)}</div>` : ''}
  </div>
  <div style="position:absolute;left:74px;top:356px;display:flex;gap:18px;font-family:'Geist Mono';font-size:23px;color:${C.dim}">
    <div>${esc(facts)}</div><div style="color:${C.gold}">▶ Tap to listen</div>
  </div>
  ${keyboard(litKeys(piece))}
</div>`
}

/** JPEG statt PNG: ein Drittel der Größe, für Vorschauen auf X und LinkedIn reicht die Qualität. */
export async function renderCard(renderer: Renderer, piece: SharePiece): Promise<Uint8Array> {
  const { node, css } = fromHtml(cardHtml(piece))
  return await renderer.render(node, { width: CARD_WIDTH, height: CARD_HEIGHT, format: 'jpeg', quality: 90, css })
}
