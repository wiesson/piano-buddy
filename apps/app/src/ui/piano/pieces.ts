import { importMatch } from '@piano/core/music/hits'
import { MAX_BEAT, MAX_DUR, MAX_NOTES, cleanTitle } from '@piano/core/music/pianoShare'
import type { NormalizedPiece, PieceNote } from './agentPiano'

/**
 * `imported`: kam über einen geteilten Link; sein X-Handle bleibt beim Weiterteilen stehen.
 * `updatedAt`: Modell oder Handle später geändert (für den Abgleich mit dem Profil, `savedAt` bleibt).
 */
export type LibraryPiece = NormalizedPiece & { id: string; savedAt: number; updatedAt?: number; imported?: boolean }

const KEY = 'piano.library.v1'
export const MAX_PIECES = 60
/** Hier gelöschte Stücke, deren Löschen noch nicht im Profil angekommen ist: id → Zeitpunkt */
const DELETED_KEY = 'piano.library.deleted.v1'
/** Welche Fassung jedes Stücks das Profil schon hat, je Geräteschlüssel */
const PUSHED_KEY = 'piano.library.pushed.v1'
/** Die Liste hat sich hier geändert (hochladen) bzw. durch den Abgleich (neu laden) */
export const LIBRARY_LOCAL_EVENT = 'piano-library-local'
export const LIBRARY_REMOTE_EVENT = 'piano-library-remote'

const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
const m = (name: string) => (Number(name.slice(1)) + 1) * 12 + PC[name[0]]

function ereignishorizont(): NormalizedPiece {
  const chords: Record<string, { osti: string[]; bass: string; fifth: string }> = {
    Am: { osti: ['A4', 'E5', 'C5', 'E5'], bass: 'A2', fifth: 'E3' },
    F: { osti: ['F4', 'E5', 'A4', 'E5'], bass: 'F2', fifth: 'C3' },
    C: { osti: ['G4', 'E5', 'C5', 'E5'], bass: 'C3', fifth: 'G3' },
    G: { osti: ['G4', 'D5', 'B4', 'D5'], bass: 'G2', fifth: 'D3' },
  }
  const prog = ['Am', 'F', 'C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F', 'C']
  const melody: Record<number, [string, number][]> = {
    4: [['A5', 2], ['B5', 1], ['C6', 1]],
    5: [['A5', 4]],
    6: [['G5', 2], ['E5', 2]],
    7: [['D5', 3], ['G5', 1]],
    8: [['A5', 2], ['C6', 2]],
    9: [['B5', 2], ['A5', 2]],
    10: [['G5', 2], ['C6', 2]],
    11: [['B5', 3], ['G5', 1]],
    12: [['A5', 4]],
    13: [['A5', 2], ['B5', 2]],
    14: [['C6', 4]],
  }
  const notes: PieceNote[] = []
  prog.forEach((name, bar) => {
    const c = chords[name]
    const b0 = bar * 4
    const swell = 48 + bar * 3
    const step = bar >= 8 && bar <= 11 ? 0.25 : 0.5
    for (let i = 0; i < 4 / step; i++) {
      notes.push({ midi: m(c.osti[i % 4]), beat: b0 + i * step, dur: step * 0.9, velocity: swell - (i % 2 ? 8 : 0), hand: 'R' })
    }
    notes.push({ midi: m(c.bass), beat: b0, dur: 3.9, velocity: swell + 8, hand: 'L' })
    if (bar >= 4) notes.push({ midi: m(c.fifth), beat: b0, dur: 3.9, velocity: swell, hand: 'L' })
    if (bar >= 8) notes.push({ midi: m(c.bass), beat: b0 + 2, dur: 1.9, velocity: swell - 4, hand: 'L' })
    let off = 0
    for (const [n, d] of melody[bar] ?? []) {
      notes.push({ midi: m(n), beat: b0 + off, dur: d * 0.97, velocity: Math.min(110, swell + 30), hand: 'R' })
      off += d
    }
  })
  const end = prog.length * 4
  for (const n of ['A2', 'E3', 'A3']) notes.push({ midi: m(n), beat: end, dur: 6, velocity: 70, hand: 'L' })
  for (const n of ['C4', 'E4', 'A4', 'C5', 'E5']) notes.push({ midi: m(n), beat: end, dur: 6, velocity: 70, hand: 'R' })
  return { title: 'Ereignishorizont', bpm: 80, notes }
}

function leuchtreklame(): NormalizedPiece {
  const chords: Record<string, { stab: string[]; root: string; fifth: string }> = {
    C: { stab: ['E4', 'G4', 'C5'], root: 'C2', fifth: 'G2' },
    G: { stab: ['D4', 'G4', 'B4'], root: 'G2', fifth: 'D3' },
    Am: { stab: ['E4', 'A4', 'C5'], root: 'A2', fifth: 'E3' },
    F: { stab: ['F4', 'A4', 'C5'], root: 'F2', fifth: 'C3' },
  }
  const prog = ['C', 'G', 'Am', 'F']
  const hook: [string, number, number][][] = [
    [['E5', 0, 0.5], ['G5', 0.5, 0.5], ['C6', 1, 1], ['B5', 2, 0.5], ['G5', 2.5, 1.5]],
    [['D5', 0, 0.5], ['G5', 0.5, 0.5], ['B5', 1, 1], ['A5', 2, 0.5], ['G5', 2.5, 1.5]],
    [['E5', 0, 0.5], ['A5', 0.5, 0.5], ['C6', 1, 1], ['B5', 2, 0.5], ['A5', 2.5, 0.5], ['E5', 3, 1]],
    [['F5', 0, 0.5], ['A5', 0.5, 0.5], ['C6', 1, 1.5], ['B5', 2.5, 0.5], ['G5', 3, 1]],
  ]
  const notes: PieceNote[] = []
  for (let bar = 0; bar < 16; bar++) {
    const c = chords[prog[bar % 4]]
    const b0 = bar * 4
    const octave = m(c.root) + 12
    for (const [n, at, d, v] of [
      [m(c.root), 0, 1.4, 82],
      [m(c.root), 1.5, 0.45, 70],
      [octave, 2, 0.9, 76],
      [m(c.root), 3, 0.45, 68],
      [m(c.fifth), 3.5, 0.45, 66],
    ] as [number, number, number, number][]) {
      notes.push({ midi: n, beat: b0 + at, dur: d, velocity: v, hand: 'L' })
    }
    const busy = bar >= 8 && bar < 12
    const hits = busy ? [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5] : [0.5, 1.5, 2.5, 3.5]
    for (const at of hits) {
      const accent = at % 1 === 0.5
      for (const n of c.stab) {
        notes.push({ midi: m(n), beat: b0 + at, dur: 0.4, velocity: (accent ? 66 : 52) - (bar >= 4 ? 6 : 0), hand: 'R' })
      }
    }
    if (bar >= 4) {
      for (const [n, at, d] of hook[bar % 4]) {
        notes.push({ midi: m(n), beat: b0 + at, dur: d * 0.95, velocity: busy ? 104 : 94, hand: 'R' })
      }
    }
  }
  const end = 64
  for (const n of ['C2', 'C3']) notes.push({ midi: m(n), beat: end, dur: 3, velocity: 84, hand: 'L' })
  for (const n of ['E4', 'G4', 'C5', 'E5', 'G5']) notes.push({ midi: m(n), beat: end, dur: 3, velocity: 80, hand: 'R' })
  return { title: 'Leuchtreklame', bpm: 116, notes }
}

export function titleKey(title: string): string {
  return cleanTitle(title).toLocaleLowerCase('de')
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Date.now() + Math.random())
}

const SEEDED_KEY = 'piano.seeded.v1'

const BUILT_IN: { id: string; make: () => NormalizedPiece }[] = [
  { id: 'ereignishorizont', make: ereignishorizont },
  { id: 'leuchtreklame', make: leuchtreklame },
]

/** Ein eingebautes Stück frisch erzeugt, z. B. für den Song des Monats (scripts/seedArgs.ts) */
export function builtInPiece(id: string): NormalizedPiece | undefined {
  return BUILT_IN.find((b) => b.id === id)?.make()
}

/** Nur eigene Stücke dürfen in den Song des Monats: keine eingebauten, keine aus fremden Links. */
export function isOwnPiece(piece: LibraryPiece): boolean {
  return !piece.imported && !isBuiltIn(piece)
}

/** Eingebaute Stücke hat jedes Gerät selbst; sie gehen nicht ins Profil. */
export function isBuiltIn(piece: { id: string }): boolean {
  return BUILT_IN.some((b) => b.id === piece.id)
}

/** Eingebaute Stücke kommen je einmal dazu; wer eins gelöscht hat, bekommt es nicht zurück. */
function withBuiltIns(pieces: LibraryPiece[]): LibraryPiece[] {
  let seeded: string[] = []
  try {
    seeded = JSON.parse(localStorage.getItem(SEEDED_KEY) ?? '[]') as string[]
  } catch {
    seeded = []
  }
  if (BUILT_IN.every((b) => seeded.includes(b.id))) return pieces
  const missing = BUILT_IN.filter((b) => !seeded.includes(b.id) && !pieces.some((p) => p.id === b.id))
  try {
    localStorage.setItem(SEEDED_KEY, JSON.stringify(BUILT_IN.map((b) => b.id)))
  } catch {
    // privater Modus: dann eben bei jedem Laden
  }
  return [...pieces, ...missing.map((b) => ({ ...b.make(), id: b.id, savedAt: 0 }))]
}

const between = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi

function isNote(n: unknown): n is PieceNote {
  if (!n || typeof n !== 'object') return false
  const x = n as Record<string, unknown>
  return (
    between(x.midi, 21, 108) &&
    between(x.beat, 0, MAX_BEAT) &&
    between(x.dur, 0.001, MAX_DUR) &&
    between(x.velocity, 1, 127) &&
    (x.hand === undefined || x.hand === 'L' || x.hand === 'R')
  )
}

function isLibraryPiece(p: unknown): p is LibraryPiece {
  if (!p || typeof p !== 'object') return false
  const x = p as Record<string, unknown>
  return (
    typeof x.id === 'string' &&
    typeof x.title === 'string' &&
    x.title.trim() !== '' &&
    between(x.bpm, 20, 240) &&
    typeof x.savedAt === 'number' &&
    (x.updatedAt === undefined || typeof x.updatedAt === 'number') &&
    Array.isArray(x.notes) &&
    x.notes.length > 0 &&
    x.notes.length <= MAX_NOTES &&
    x.notes.every(isNote) &&
    (x.model === undefined || typeof x.model === 'string') &&
    (x.handle === undefined || typeof x.handle === 'string') &&
    (x.imported === undefined || typeof x.imported === 'boolean')
  )
}

export function loadLibrary(): LibraryPiece[] {
  try {
    const raw = localStorage.getItem(KEY)
    const parsed = raw === null ? [] : (JSON.parse(raw) as unknown)
    return withBuiltIns(Array.isArray(parsed) ? parsed.filter(isLibraryPiece) : [])
  } catch {
    return withBuiltIns([])
  }
}

/** `from: 'remote'` schreibt den Stand des Abgleichs und sagt dem offenen Klavier, dass es neu laden soll. */
export function saveLibrary(pieces: LibraryPiece[], from: 'local' | 'remote' = 'local') {
  try {
    const raw = JSON.stringify(pieces.slice(0, MAX_PIECES))
    if (localStorage.getItem(KEY) === raw) return
    localStorage.setItem(KEY, raw)
  } catch {
    // voller Speicher: die Liste gilt bis zum Neuladen
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(from === 'remote' ? LIBRARY_REMOTE_EVENT : LIBRARY_LOCAL_EVENT))
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // ohne Speicher wird beim nächsten Mal eben noch einmal abgeglichen
  }
}

/** Gelöschtes Stück für den Abgleich merken (eingebaute nicht, die kennt das Profil nie) */
export function markDeleted(piece: LibraryPiece) {
  if (isBuiltIn(piece)) return
  writeJson(DELETED_KEY, { ...deletedPieces(), [piece.id]: Math.max(Date.now(), versionOfPiece(piece) + 1) })
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(LIBRARY_LOCAL_EVENT))
}

export function deletedPieces(): Record<string, number> {
  return readJson<Record<string, number>>(DELETED_KEY, {})
}

export function clearDeleted(ids: string[]) {
  const rest = { ...deletedPieces() }
  for (const id of ids) delete rest[id]
  writeJson(DELETED_KEY, rest)
}

const versionOfPiece = (p: LibraryPiece) => Math.max(p.savedAt, p.updatedAt ?? 0)

/** Fassungen, die das Profil zu diesem Geräteschlüssel schon hat; ein neuer Schlüssel fängt leer an */
export function pushedVersions(token: string): Record<string, number> {
  const stored = readJson<{ token?: string; versions?: Record<string, number> }>(PUSHED_KEY, {})
  return stored.token === token && stored.versions ? stored.versions : {}
}

export function setPushedVersions(token: string, versions: Record<string, number>) {
  writeJson(PUSHED_KEY, { token, versions })
}

/** Gleicher Titel ersetzt das alte Stück; das neueste steht oben. */
// Ohne neues Modell bleibt das eigene bisherige stehen: Ein Agent, der ein Stück überarbeitet, nennt es nicht immer neu.
export function upsertPiece(
  pieces: LibraryPiece[],
  piece: NormalizedPiece & { imported?: boolean },
): { pieces: LibraryPiece[]; saved: LibraryPiece } {
  // Ein geöffneter Link: dieselben Noten bleiben, wie sie sind (das eigene Stück bleibt eigen und einreichbar);
  // andere Noten unter gleichem Titel kommen mit Nummer dazu, statt etwas zu ersetzen
  if (piece.imported) {
    const match = importMatch(pieces, piece)
    if ('reuse' in match) return { pieces, saved: match.reuse }
    piece = { ...piece, title: match.title }
  }
  const existing = pieces.find((p) => titleKey(p.title) === titleKey(piece.title))
  const model = piece.imported || existing?.imported ? piece.model : (piece.model ?? existing?.model)
  // savedAt steigt immer: Zwei Fassungen in derselben Millisekunde bekämen sonst denselben Link aus dem Speicher
  const savedAt = Math.max(Date.now(), (existing?.savedAt ?? 0) + 1)
  const saved: LibraryPiece = { ...piece, id: existing?.id ?? newId(), savedAt }
  if (model) saved.model = model
  else delete saved.model
  return { pieces: [saved, ...pieces.filter((p) => p.id !== saved.id)].slice(0, MAX_PIECES), saved }
}

/** Modell und Name ändern das Stück nicht: Es bleibt an seinem Platz, leere Werte fallen weg. */
export function setPieceFields(pieces: LibraryPiece[], id: string, fields: { model?: string; handle?: string }): LibraryPiece[] {
  return pieces.map((p) => {
    if (p.id !== id) return p
    const next = { ...p, updatedAt: Math.max(Date.now(), versionOfPiece(p) + 1) }
    for (const key of ['model', 'handle'] as const) {
      if (!(key in fields)) continue
      const value = fields[key]
      if (value) next[key] = value
      else delete next[key]
    }
    return next
  })
}

export function findPiece(pieces: LibraryPiece[], title: string): LibraryPiece | undefined {
  const key = titleKey(title)
  return pieces.find((p) => titleKey(p.title) === key) ?? pieces.find((p) => titleKey(p.title).includes(key))
}
