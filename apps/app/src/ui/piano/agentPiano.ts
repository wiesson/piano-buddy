import { createRovingFocus, definePrimitive } from '@ui-sdk/core'
import { locale } from '@piano/core/i18n'
import { displayNoteLabel } from '@piano/core/i18n/noteNames'
import { parseNote as parseCoreNote } from '@piano/core/music/notes'

export const PIANO_LO = 36
export const PIANO_HI = 84

export type PieceNote = {
  midi: number
  beat: number
  dur: number
  velocity: number
  hand?: 'L' | 'R'
}

export type NormalizedPiece = {
  title: string
  bpm: number
  notes: PieceNote[]
}

const MAX_PIECE_NOTES = 512

export function parsePianoNote(input: number | string): number {
  let midi: number
  if (typeof input === 'number') {
    midi = Math.round(input)
  } else if (typeof input === 'string') {
    const s = input.trim()
    if (/^\d+$/.test(s)) {
      midi = Number(s)
    } else {
      const m = /^([A-Ga-g])(#|b)(-?\d)$/.exec(s)
      if (m) {
        const [, rawLetter, acc, oct] = m
        const letter = rawLetter.toUpperCase()
        const base: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
        midi = (Number(oct) + 1) * 12 + base[letter] + (acc === '#' ? 1 : -1)
      } else if (/^([Bb])(-?\d)$/.test(s) && locale === 'en') {
        const oct = Number(s.slice(1))
        midi = (oct + 1) * 12 + 11
      } else {
        const capitalized = s.charAt(0).toUpperCase() + s.slice(1)
        midi = parseCoreNote(capitalized)
      }
    }
  } else {
    throw new Error('Note must be a MIDI number (36..84) or note name like "C4" or "F#4".')
  }
  if (!Number.isFinite(midi) || midi < 21 || midi > 108) {
    throw new Error(`MIDI note ${String(input)} out of range (21..108).`)
  }
  return midi
}

export function normalizePiece(input: unknown): NormalizedPiece {
  const obj = Array.isArray(input) ? { notes: input } : (input as Record<string, unknown> | null)
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.notes) || obj.notes.length === 0) {
    throw new Error('Piece must be { title?, bpm?, notes: [{ note|midi, beat?, dur?, velocity?, hand? }] }.')
  }
  if (obj.notes.length > MAX_PIECE_NOTES) {
    throw new Error(`Piece exceeds maximum of ${MAX_PIECE_NOTES} notes.`)
  }
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 80) : 'Untitled'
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
    if (!Number.isFinite(dur) || dur <= 0 || dur > 32) {
      throw new Error(`Note ${i} has invalid duration.`)
    }
    const rawBeat = n.beat ?? n.start
    const beat = rawBeat === undefined ? cursor : Number(rawBeat)
    if (!Number.isFinite(beat) || beat < 0) {
      throw new Error(`Note ${i} has invalid beat.`)
    }
    if (rawBeat === undefined) cursor += dur
    const hand = n.hand === 'L' || n.hand === 'R' ? n.hand : undefined
    const rawVel = n.velocity === undefined ? (hand === 'L' ? 64 : 80) : Number(n.velocity)
    const velocity = Math.max(1, Math.min(127, Math.round(Number.isFinite(rawVel) ? rawVel : 80)))
    return { midi, beat, dur, velocity, ...(hand ? { hand } : {}) }
  })

  return { title, bpm, notes }
}

export type AgentPianoOptions = {
  range?: string
  playing?: boolean
  title?: string
  bpm?: number
  activeNotes?: string
  lastPlayed?: string
  audioState?: string
  onPlayNote?: (midi: number, durationMs: number, velocity: number) => void
  onPlayChord?: (midis: number[], durationMs: number, velocity: number) => void
  onPlayPiece?: (piece: NormalizedPiece) => void
  onStop?: () => void
}

export const agentPiano = definePrimitive({
  name: 'piano',
  options: {
    range: 'string',
    playing: 'boolean',
    title: 'string',
    bpm: 'number',
    activeNotes: 'string',
    lastPlayed: 'string',
    audioState: 'string',
    onPlayNote: 'callback',
    onPlayChord: 'callback',
    onPlayPiece: 'callback',
    onStop: 'callback',
  },
  state: (o: AgentPianoOptions) => ({
    range: o.range ?? `${displayNoteLabel(PIANO_LO)}–${displayNoteLabel(PIANO_HI)} (${PIANO_LO}–${PIANO_HI})`,
    playing: o.playing ?? false,
    title: o.title ?? '',
    bpm: o.bpm ?? 90,
    activeNotes: o.activeNotes ?? '',
    lastPlayed: o.lastPlayed ?? '',
    audioState: o.audioState ?? 'idle',
    focused: null as string | null,
  }),
  sync: (o) => ({
    ...(o.range === undefined ? {} : { range: o.range }),
    ...(o.playing === undefined ? {} : { playing: o.playing }),
    ...(o.title === undefined ? {} : { title: o.title }),
    ...(o.bpm === undefined ? {} : { bpm: o.bpm }),
    ...(o.activeNotes === undefined ? {} : { activeNotes: o.activeNotes }),
    ...(o.lastPlayed === undefined ? {} : { lastPlayed: o.lastPlayed }),
    ...(o.audioState === undefined ? {} : { audioState: o.audioState }),
  }),
  controlled: ['range', 'playing', 'title', 'bpm', 'activeNotes', 'lastPlayed', 'audioState'],
  api: (context) => {
    const roving = createRovingFocus(context, {
      slot: 'key',
      key: 'focused',
      orientation: () => 'horizontal',
      loop: () => false,
      remember: true,
      preferred: (item) => item.key === '60',
    })
    return {
      roving,
      keys: () =>
        Array.from({ length: PIANO_HI - PIANO_LO + 1 }, (_, i) => {
          const midi = PIANO_LO + i
          return { value: String(midi), label: `${displayNoteLabel(midi)} (${midi})` }
        }),
      playNote: (note: number | string, durationMs = 500, velocity = 80) => {
        const midi = parsePianoNote(note)
        const ms = Math.max(50, Math.min(10_000, Number(durationMs) || 500))
        const vel = Math.max(1, Math.min(127, Math.round(Number(velocity) || 80)))
        context.options().onPlayNote?.(midi, ms, vel)
        return `Played ${displayNoteLabel(midi)} (${midi})`
      },
      playChord: (notes: (number | string)[], durationMs = 800, velocity = 78) => {
        if (!Array.isArray(notes) || notes.length === 0) {
          throw new Error('playChord requires a non-empty array of notes.')
        }
        const midis = [...new Set(notes.map(parsePianoNote))]
        const ms = Math.max(50, Math.min(10_000, Number(durationMs) || 800))
        const vel = Math.max(1, Math.min(127, Math.round(Number(velocity) || 78)))
        context.options().onPlayChord?.(midis, ms, vel)
        return `Played chord ${midis.map((m) => displayNoteLabel(m)).join(' + ')}`
      },
      playPiece: (piece: unknown) => {
        const normalized = normalizePiece(piece)
        context.options().onPlayPiece?.(normalized)
        return `Playing "${normalized.title}" (${normalized.notes.length} notes, ${normalized.bpm} BPM)`
      },
      stop: () => {
        context.options().onStop?.()
        return 'Stopped'
      },
      keydown: (event: KeyboardEvent, el: HTMLElement) => roving.keydown(event, el),
    }
  },
  slots: (slot) => ({
    root: slot({
      attrs: (state) => ({
        role: 'group',
        ...(state.playing ? { 'data-playing': '' } : {}),
      }),
    }),
    key: slot<{ value: string }>({
      props: { value: 'string' },
      attrs: (state, part) => ({
        type: 'button',
        tabindex: part.api.roving.tabIndex(state, part),
      }),
      press: ({ api, key }) => api.playNote(Number(key)),
      on: {
        keydown: (event, { el, api }) => {
          if (el) api.keydown(event, el)
        },
      },
      bind: (el, part) => part.api.roving.bind(el, part),
    }),
  }),
  agent: {
    actions: ['playNote', 'playChord', 'playPiece', 'stop'],
    items: (api) => api.keys(),
  },
})
