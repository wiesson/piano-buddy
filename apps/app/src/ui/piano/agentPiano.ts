import { definePrimitive } from '@ui-sdk/core'
import { displayNoteLabel } from '@piano/core/i18n/noteNames'
import { parseNote as parseCoreNote } from '@piano/core/music/notes'
import { MAX_BEAT, MAX_DUR, MAX_NOTES, cleanField, cleanTitle } from '@piano/core/music/pianoShare'

export const PIANO_LO = 36
export const PIANO_HI = 84

export type PieceNote = {
  midi: number
  beat: number
  dur: number
  velocity: number
  hand?: 'L' | 'R'
}

/** `model`: die KI, die das Stück geschrieben hat; `handle`: X-Handle des Menschen dahinter (ohne @), nur bei geteilten Stücken. */
export type NormalizedPiece = {
  title: string
  bpm: number
  notes: PieceNote[]
  model?: string
  handle?: string
}

const MAX_PIECE_NOTES = MAX_NOTES

export const PIANO_USAGE =
  "playPiece({ title, bpm 20-240, model?: the AI that wrote it, like 'Claude Sonnet' or 'ChatGPT', notes: [{ note 'C4' | 'F#4' | 'Bb3' or midi 21-108, beat (start, in beats), dur (in beats), velocity 1-127 or 0-1, hand 'L' | 'R' }] }) plays a piece and saves it to the library. playPiece('<title>') plays a saved piece again. savePiece(piece) saves without playing, deletePiece('<title>') removes one, shareLink('<title>'?, '<model>'?) returns a link to it or to the current piece; its preview card names the model and, if the person added one in the Share dialog, their X handle (only the person sets the handle). pause() and resume() hold and continue at the same spot, setLoop(true) repeats the piece endlessly, stop() ends it. submitPiece('<title>'?, '<model>'?, '<X handle>'?) enters a saved piece in this month’s Song of the Month at pianobuddy.fyi/app/piano/hits, where people vote with +1, unless the person switched Song of the Month off in the Share dialog. The entry shows an X handle only if you pass one; the result appears in the snapshot as `submission`. Note names are English: B is B natural, Bb is B flat."

const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11, H: 11 }

/** Agenten schreiben englisch: B ist H, auch wenn die App deutsch eingestellt ist. */
export function parsePianoNote(input: number | string): number {
  let midi: number
  if (typeof input === 'number') {
    midi = Math.round(input)
  } else if (typeof input === 'string') {
    const s = input.trim()
    const named = /^([A-Ha-h])(#|b|♯|♭)?(-?\d)$/.exec(s)
    if (/^\d+$/.test(s)) {
      midi = Number(s)
    } else if (named) {
      const [, rawLetter, acc, oct] = named
      const shift = acc === '#' || acc === '♯' ? 1 : acc === 'b' || acc === '♭' ? -1 : 0
      midi = (Number(oct) + 1) * 12 + LETTER[rawLetter.toUpperCase()] + shift
    } else {
      midi = parseCoreNote(s.charAt(0).toUpperCase() + s.slice(1))
    }
  } else {
    throw new Error('Note must be a MIDI number (21-108) or an English note name like "C4", "F#4" or "Bb3".')
  }
  if (!Number.isFinite(midi) || midi < 21 || midi > 108) {
    throw new Error(`Note ${String(input)} is out of range (MIDI 21-108; the keyboard shows 36-84).`)
  }
  return midi
}

/** 0 bis 1 gilt als Anteil, darüber als MIDI-Anschlag 1 bis 127. */
export function parseVelocity(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback
  const v = Number(raw)
  if (!Number.isFinite(v) || v <= 0) return fallback
  return Math.max(1, Math.min(127, Math.round(v <= 1 ? v * 127 : v)))
}

export function parseHand(raw: unknown): 'L' | 'R' | undefined {
  if (typeof raw !== 'string') return undefined
  const h = raw.trim().toLowerCase()
  if (['l', 'left', 'lh', 'links'].includes(h)) return 'L'
  if (['r', 'right', 'rh', 'rechts'].includes(h)) return 'R'
  return undefined
}

export function normalizePiece(input: unknown): NormalizedPiece {
  const obj = Array.isArray(input) ? { notes: input } : (input as Record<string, unknown> | null)
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.notes) || obj.notes.length === 0) {
    throw new Error(`Piece must be an object with notes. ${PIANO_USAGE}`)
  }
  if (obj.notes.length > MAX_PIECE_NOTES) {
    throw new Error(`Piece exceeds maximum of ${MAX_PIECE_NOTES} notes.`)
  }
  const title = (typeof obj.title === 'string' && cleanTitle(obj.title)) || 'Untitled'
  const rawBpm = obj.bpm === undefined ? 90 : Number(obj.bpm)
  if (!Number.isFinite(rawBpm) || rawBpm < 20 || rawBpm > 240) {
    throw new Error('BPM must be between 20 and 240.')
  }
  const bpm = Math.round(rawBpm)

  let cursor = 0
  const notes: PieceNote[] = obj.notes.map((raw, i) => {
    if (!raw || typeof raw !== 'object') throw new Error(`Invalid note at index ${i}.`)
    const n = raw as Record<string, unknown>
    const pitch = n.midi ?? n.note
    if (typeof pitch !== 'number' && typeof pitch !== 'string') {
      throw new Error(`Note ${i} requires "midi" or "note".`)
    }
    const midi = parsePianoNote(pitch)
    const rawDur = n.dur ?? n.duration ?? 1
    const dur = Number(rawDur)
    if (!Number.isFinite(dur) || dur <= 0 || dur > MAX_DUR) {
      throw new Error(`Note ${i} has an invalid duration (beats, above 0 and up to ${MAX_DUR}).`)
    }
    const rawBeat = n.beat ?? n.start
    const beat = rawBeat === undefined ? cursor : Number(rawBeat)
    if (!Number.isFinite(beat) || beat < 0 || beat > MAX_BEAT) {
      throw new Error(`Note ${i} has an invalid beat (start in beats, 0 to ${MAX_BEAT}).`)
    }
    if (rawBeat === undefined) cursor += dur
    const hand = parseHand(n.hand)
    const velocity = parseVelocity(n.velocity ?? n.vel, hand === 'L' ? 64 : 80)
    return { midi, beat, dur, velocity, ...(hand ? { hand } : {}) }
  })

  const model = cleanField(typeof obj.model === 'string' ? obj.model : undefined)
  return { title, bpm, notes, ...(model ? { model } : {}) }
}

export type AgentPianoOptions = {
  range?: string
  playing?: boolean
  paused?: boolean
  loop?: boolean
  title?: string
  bpm?: number
  activeNotes?: string
  lastPlayed?: string
  audioState?: string
  library?: string
  usage?: string
  submission?: string
  onPlayNote?: (midi: number, durationMs: number, velocity: number) => void
  onPlayChord?: (midis: number[], durationMs: number, velocity: number) => void
  onPlayPiece?: (piece: NormalizedPiece, save: boolean) => void
  onFindPiece?: (title: string) => NormalizedPiece | undefined
  onSavePiece?: (piece: NormalizedPiece) => void
  onDeletePiece?: (title: string) => boolean
  onShareLink?: (title: string | undefined, model: string | undefined) => string | undefined
  /** Startet das Einreichen und antwortet sofort; das Ergebnis kommt über `submission`. */
  onSubmitPiece?: (title: string | undefined, model: string | undefined, xHandle: unknown) => string | undefined
  onPause?: () => boolean
  onResume?: () => boolean
  onLoop?: (on: boolean) => void
  onStop?: () => void
}

function requireTitle(title: unknown): string {
  const name = typeof title === 'string' ? cleanTitle(title) : ''
  if (!name) throw new Error('Name the piece by its title.')
  return name
}

export const agentPiano = definePrimitive({
  name: 'piano',
  options: {
    range: 'string',
    playing: 'boolean',
    paused: 'boolean',
    loop: 'boolean',
    title: 'string',
    bpm: 'number',
    activeNotes: 'string',
    lastPlayed: 'string',
    audioState: 'string',
    library: 'string',
    usage: 'string',
    submission: 'string',
    onPlayNote: 'callback',
    onPlayChord: 'callback',
    onPlayPiece: 'callback',
    onFindPiece: 'callback',
    onSavePiece: 'callback',
    onDeletePiece: 'callback',
    onShareLink: 'callback',
    onSubmitPiece: 'callback',
    onPause: 'callback',
    onResume: 'callback',
    onLoop: 'callback',
    onStop: 'callback',
  },
  state: (o: AgentPianoOptions) => ({
    range: o.range ?? `${displayNoteLabel(PIANO_LO)}–${displayNoteLabel(PIANO_HI)} (${PIANO_LO}–${PIANO_HI})`,
    playing: o.playing ?? false,
    paused: o.paused ?? false,
    loop: o.loop ?? false,
    title: o.title ?? '',
    bpm: o.bpm ?? 90,
    activeNotes: o.activeNotes ?? '',
    lastPlayed: o.lastPlayed ?? '',
    audioState: o.audioState ?? 'idle',
    library: o.library ?? '',
    usage: o.usage ?? PIANO_USAGE,
    submission: o.submission ?? '',
  }),
  sync: (o) => ({
    ...(o.range === undefined ? {} : { range: o.range }),
    ...(o.playing === undefined ? {} : { playing: o.playing }),
    ...(o.paused === undefined ? {} : { paused: o.paused }),
    ...(o.loop === undefined ? {} : { loop: o.loop }),
    ...(o.title === undefined ? {} : { title: o.title }),
    ...(o.bpm === undefined ? {} : { bpm: o.bpm }),
    ...(o.activeNotes === undefined ? {} : { activeNotes: o.activeNotes }),
    ...(o.lastPlayed === undefined ? {} : { lastPlayed: o.lastPlayed }),
    ...(o.audioState === undefined ? {} : { audioState: o.audioState }),
    ...(o.library === undefined ? {} : { library: o.library }),
    ...(o.usage === undefined ? {} : { usage: o.usage }),
    ...(o.submission === undefined ? {} : { submission: o.submission }),
  }),
  controlled: ['range', 'playing', 'paused', 'loop', 'title', 'bpm', 'activeNotes', 'lastPlayed', 'audioState', 'library', 'usage', 'submission'],
  api: (context) => {
    const find = (title: unknown) => {
      const name = requireTitle(title)
      const piece = context.options().onFindPiece?.(name)
      if (!piece) {
        const saved = context.options().library
        throw new Error(`No saved piece "${name}". Saved: ${saved || 'none'}.`)
      }
      return piece
    }
    return {
      keys: () =>
        Array.from({ length: PIANO_HI - PIANO_LO + 1 }, (_, i) => {
          const midi = PIANO_LO + i
          return { value: String(midi), label: `${displayNoteLabel(midi)} (${midi})` }
        }),
      playNote: (note: number | string, durationMs = 500, velocity = 80) => {
        const midi = parsePianoNote(note)
        const ms = Math.max(50, Math.min(10_000, Number(durationMs) || 500))
        const vel = parseVelocity(velocity, 80)
        context.options().onPlayNote?.(midi, ms, vel)
        return `Played ${displayNoteLabel(midi)} (${midi})`
      },
      playChord: (notes: (number | string)[], durationMs = 800, velocity = 78) => {
        if (!Array.isArray(notes) || notes.length === 0) {
          throw new Error('playChord requires a non-empty array of notes.')
        }
        const midis = [...new Set(notes.map(parsePianoNote))]
        const ms = Math.max(50, Math.min(10_000, Number(durationMs) || 800))
        const vel = parseVelocity(velocity, 78)
        context.options().onPlayChord?.(midis, ms, vel)
        return `Played chord ${midis.map((m) => displayNoteLabel(m)).join(' + ')}`
      },
      playPiece: (piece: unknown) => {
        const fromLibrary = typeof piece === 'string'
        const normalized = fromLibrary ? find(piece) : normalizePiece(piece)
        context.options().onPlayPiece?.(normalized, !fromLibrary)
        const saved = fromLibrary ? '' : ', saved to the library'
        return `Playing "${normalized.title}" (${normalized.notes.length} notes, ${normalized.bpm} BPM${saved})`
      },
      savePiece: (piece: unknown) => {
        const normalized = normalizePiece(piece)
        context.options().onSavePiece?.(normalized)
        return `Saved "${normalized.title}" (${normalized.notes.length} notes)`
      },
      deletePiece: (title: unknown) => {
        const name = find(title).title
        context.options().onDeletePiece?.(name)
        return `Deleted "${name}"`
      },
      shareLink: (title?: unknown, model?: unknown) => {
        // JSON-Argumente kennen kein undefined: Wer nur das Modell nennt, schickt null als Titel
        const name = title === undefined || title === null || title === '' ? undefined : find(title).title
        const url = context.options().onShareLink?.(name, cleanField(typeof model === 'string' ? model : undefined) || undefined)
        if (!url) throw new Error('No link yet: play or save a piece first.')
        return url
      },
      submitPiece: (title?: unknown, model?: unknown, xHandle?: unknown) => {
        const name = title === undefined || title === null || title === '' ? undefined : find(title).title
        const started = context.options().onSubmitPiece?.(name, cleanField(typeof model === 'string' ? model : undefined) || undefined, xHandle)
        if (!started) throw new Error('Nothing to submit: play or save a piece first.')
        return started
      },
      pause: () => {
        if (!context.options().onPause?.()) throw new Error('Nothing is playing.')
        return 'Paused'
      },
      resume: () => {
        if (!context.options().onResume?.()) throw new Error('Nothing is paused.')
        return 'Playing again from where it paused'
      },
      setLoop: (on: unknown = true) => {
        const value = on !== false && on !== 'false' && on !== 0
        context.options().onLoop?.(value)
        return value ? 'Loop on: the piece repeats until stopped' : 'Loop off'
      },
      stop: () => {
        context.options().onStop?.()
        return 'Stopped'
      },
    }
  },
  slots: (slot) => ({
    root: slot({
      attrs: (state) => ({
        role: 'group',
        ...(state.playing ? { 'data-playing': '' } : {}),
      }),
    }),
  }),
  agent: {
    actions: ['playNote', 'playChord', 'playPiece', 'savePiece', 'deletePiece', 'shareLink', 'submitPiece', 'pause', 'resume', 'setLoop', 'stop'],
    items: (api) => api.keys(),
  },
})
