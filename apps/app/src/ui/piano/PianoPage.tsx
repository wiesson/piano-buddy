import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { registerTools } from '@ui-sdk/react/agent'
import { createParts } from '@ui-sdk/react/primitive'
import { audioContext, getPiano, holdNote, playNote, stopAll } from '@piano/core/audio/audio'
import { t } from '@piano/core/i18n'
import { isBlack } from '@piano/core/music/notes'
import { displayNoteLabel } from '@piano/core/i18n/noteNames'
import { AppBar } from '@piano/ui/shared/AppBar'
import { BackIcon } from '@piano/ui/shared/icons'
import { usePrefersLight } from '@piano/ui/shared/usePrefersLight'
import { useThemeColor } from '@piano/ui/shared/useThemeColor'
import { sinkAgent } from '../sink/sinkAgent'
import { PIANO_HI, PIANO_LO, agentPiano, type NormalizedPiece } from './agentPiano'
import '../../styles/piano.css'

const pianoParts = createParts(agentPiano, { root: 'div', key: 'button' })

type ActiveHand = 'L' | 'R' | 'user'

type KeyLayout = {
  whites: number[]
  blacks: { midi: number; leftPct: number; widthPct: number }[]
}

function buildLayout(): KeyLayout {
  const whites: number[] = []
  const whiteIndex = new Map<number, number>()
  for (let m = PIANO_LO; m <= PIANO_HI; m++) {
    if (!isBlack(m)) {
      whiteIndex.set(m, whites.length)
      whites.push(m)
    }
  }
  const count = whites.length
  const widthPct = (100 / count) * 0.62
  const blacks: { midi: number; leftPct: number; widthPct: number }[] = []
  for (let m = PIANO_LO; m <= PIANO_HI; m++) {
    if (!isBlack(m)) continue
    const prevWhite = whiteIndex.get(m - 1)
    if (prevWhite === undefined) continue
    const leftPct = ((prevWhite + 1) / count) * 100 - widthPct / 2
    blacks.push({ midi: m, leftPct, widthPct })
  }
  return { whites, blacks }
}

const LAYOUT = buildLayout()

function hasWebMCP(): boolean {
  if (typeof document === 'undefined') return false
  const doc = document as Document & { modelContext?: { registerTool?: unknown } }
  return typeof doc.modelContext?.registerTool === 'function'
}

export function PianoPage() {
  const paper = usePrefersLight()
  useThemeColor(paper ? '#f6eedf' : '#241a17')

  const [playing, setPlaying] = useState(false)
  const [title, setTitle] = useState('')
  const [bpm, setBpm] = useState(90)
  const [lastPlayed, setLastPlayed] = useState('')
  const [audioState, setAudioState] = useState<'idle' | 'suspended' | 'running'>('idle')
  const [active, setActive] = useState<Map<number, ActiveHand>>(() => new Map())
  const [progress, setProgress] = useState(0)

  const timersRef = useRef<number[]>([])
  const rafRef = useRef(0)
  const runIdRef = useRef(0)
  const countsRef = useRef<Map<number, { count: number; hand: ActiveHand }>>(new Map())
  const heldRef = useRef<Map<number, () => void>>(new Map())

  const syncAudioState = useCallback(() => {
    const ctx = audioContext()
    setAudioState(ctx.state === 'running' ? 'running' : 'suspended')
    return ctx
  }, [])

  const enableAudio = useCallback(() => {
    const ctx = syncAudioState()
    if (ctx.state === 'suspended') {
      void ctx.resume().then(() => setAudioState(ctx.state === 'running' ? 'running' : 'suspended'))
    }
  }, [syncAudioState])

  useEffect(() => {
    const piano = getPiano()
    const ctx = audioContext()
    const update = () => setAudioState(ctx.state === 'running' ? 'running' : 'suspended')
    update()
    ctx.addEventListener('statechange', update)
    void piano.load.catch(() => {})
    return () => {
      ctx.removeEventListener('statechange', update)
    }
  }, [])

  // Register WebMCP tools and expose window.pianoAgent only while /app/piano is mounted.
  useEffect(() => {
    let disposed = false
    let unregister: (() => void) | undefined
    const hadBridge = Boolean(window.pianoAgent)
    void sinkAgent().then((agent) => {
      if (disposed) return
      unregister = registerTools(agent, { allow: () => true })
      if (!window.pianoAgent) {
        window.pianoAgent = Object.assign(agent, { changes: [] as unknown[] })
      }
    })
    return () => {
      disposed = true
      unregister?.()
      if (!import.meta.env.DEV && !hadBridge) {
        delete window.pianoAgent
      }
    }
  }, [])

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) window.clearTimeout(id)
    timersRef.current = []
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = 0
  }, [])

  const setKeyLit = useCallback((midi: number, on: boolean, hand: ActiveHand) => {
    const cur = countsRef.current.get(midi)
    if (on) {
      countsRef.current.set(midi, { count: (cur?.count ?? 0) + 1, hand })
    } else if (cur) {
      if (cur.count <= 1) countsRef.current.delete(midi)
      else countsRef.current.set(midi, { count: cur.count - 1, hand: cur.hand })
    }
    setActive(() => {
      const next = new Map<number, ActiveHand>()
      for (const [m, info] of countsRef.current) next.set(m, info.hand)
      return next
    })
  }, [])

  const stop = useCallback(() => {
    runIdRef.current += 1
    clearTimers()
    stopAll()
    for (const release of heldRef.current.values()) release()
    heldRef.current.clear()
    countsRef.current.clear()
    setActive(new Map())
    setPlaying(false)
    setProgress(0)
  }, [clearTimers])

  useEffect(() => () => stop(), [stop])

  const flashKey = useCallback(
    (midi: number, ms: number, hand: ActiveHand = 'R') => {
      setKeyLit(midi, true, hand)
      const id = window.setTimeout(() => setKeyLit(midi, false, hand), ms)
      timersRef.current.push(id)
    },
    [setKeyLit],
  )

  const handlePlayNote = useCallback(
    (midi: number, durationMs: number, velocity: number) => {
      syncAudioState()
      playNote(midi, durationMs / 1000, 0, velocity)
      flashKey(midi, durationMs, 'R')
      setLastPlayed(displayNoteLabel(midi))
    },
    [flashKey, syncAudioState],
  )

  const handlePlayChord = useCallback(
    (midis: number[], durationMs: number, velocity: number) => {
      syncAudioState()
      for (const midi of midis) {
        playNote(midi, durationMs / 1000, 0, velocity)
        flashKey(midi, durationMs, 'R')
      }
      setLastPlayed(midis.map(displayNoteLabel).join(' + '))
    },
    [flashKey, syncAudioState],
  )

  const handlePlayPiece = useCallback(
    (piece: NormalizedPiece) => {
      stop()
      const runId = ++runIdRef.current
      const ctx = syncAudioState()
      setPlaying(true)
      setTitle(piece.title)
      setBpm(piece.bpm)
      setLastPlayed(`${piece.title} · ${piece.notes.length} notes · ${piece.bpm} BPM`)

      const schedule = () => {
        if (runIdRef.current !== runId) return
        const spb = 60 / piece.bpm
        const leadSec = 0.16
        const t0 = ctx.currentTime + leadSec
        const startMs = performance.now() + leadSec * 1000
        let totalBeats = 0

        for (const n of piece.notes) {
          const endBeat = n.beat + n.dur
          if (endBeat > totalBeats) totalBeats = endBeat
          const audioDur = Math.max(0.12, n.dur * spb * 0.94)
          playNote(n.midi, audioDur, t0 + n.beat * spb, n.velocity)

          const hand: ActiveHand = n.hand ?? 'R'
          const onDelay = Math.max(0, leadSec * 1000 + n.beat * spb * 1000)
          const visDur = Math.max(120, n.dur * spb * 920)
          timersRef.current.push(window.setTimeout(() => flashKey(n.midi, visDur, hand), onDelay))
        }

        const totalMs = Math.max(300, totalBeats * spb * 1000 + leadSec * 1000)
        const tick = () => {
          if (runIdRef.current !== runId) return
          const elapsed = performance.now() - startMs
          setProgress(Math.max(0, Math.min(1, elapsed / (totalBeats * spb * 1000 || 1))))
          if (elapsed < totalBeats * spb * 1000) rafRef.current = requestAnimationFrame(tick)
        }
        rafRef.current = requestAnimationFrame(tick)

        timersRef.current.push(
          window.setTimeout(() => {
            if (runIdRef.current !== runId) return
            setPlaying(false)
            setProgress(0)
          }, totalMs + 220),
        )
      }

      void getPiano().load.then(schedule, schedule)
    },
    [flashKey, stop, syncAudioState],
  )

  const pressPointer = useCallback(
    (midi: number) => {
      if (heldRef.current.has(midi)) return
      enableAudio()
      const release = holdNote(midi)
      heldRef.current.set(midi, release)
      setKeyLit(midi, true, 'user')
      setLastPlayed(displayNoteLabel(midi))
    },
    [enableAudio, setKeyLit],
  )

  const releasePointer = useCallback(
    (midi: number) => {
      const release = heldRef.current.get(midi)
      if (!release) return
      release()
      heldRef.current.delete(midi)
      setKeyLit(midi, false, 'user')
    },
    [setKeyLit],
  )

  const activeLabels = useMemo(
    () => [...active.keys()].sort((a, b) => a - b).map(displayNoteLabel).join(' '),
    [active],
  )

  const webmcp = hasWebMCP()

  return (
    <div className={`piano-page${paper ? ' paper' : ''}`}>
      <AppBar
        left={
          <Link to="/" className="icon-button" aria-label={t.practice.back}>
            <BackIcon />
          </Link>
        }
        title={<span className="appbar-text">Piano</span>}
      />

      <main className="piano-stage">
        <div className="piano-status" aria-live="polite">
          <span className={`piano-badge${webmcp ? ' ready' : ''}`}>
            {webmcp ? 'WebMCP bereit' : 'UI SDK bereit'}
          </span>
          <h2 className="piano-title">{title || 'Bereit für ein Stück'}</h2>
          <p className="piano-meta">
            {playing ? `${bpm} BPM` : lastPlayed || `${displayNoteLabel(PIANO_LO)}–${displayNoteLabel(PIANO_HI)}`}
            {activeLabels ? ` · ${activeLabels}` : ''}
          </p>
          <div className="piano-progress" aria-hidden="true">
            <span className="piano-progress-fill" style={{ transform: `scaleX(${playing ? progress : 0})` }} />
          </div>
          <div className="piano-controls">
            {audioState !== 'running' && (
              <Button className="piano-btn" aria-label="Ton einschalten" onClick={enableAudio}>
                Ton einschalten
              </Button>
            )}
            <Button className="piano-btn" aria-label="Stop" disabled={!playing} onClick={stop}>
              Stop
            </Button>
          </div>
        </div>
      </main>

      <section className="piano-dock">
        <div className="piano-felt" aria-hidden="true" />
        <pianoParts.Root
          className="ap-keys"
          aria-label="Piano"
          range={`${displayNoteLabel(PIANO_LO)}–${displayNoteLabel(PIANO_HI)} (${PIANO_LO}–${PIANO_HI})`}
          playing={playing}
          title={title}
          bpm={bpm}
          activeNotes={activeLabels}
          lastPlayed={lastPlayed}
          audioState={audioState}
          onPlayNote={handlePlayNote}
          onPlayChord={handlePlayChord}
          onPlayPiece={handlePlayPiece}
          onStop={stop}
        >
          <div className="ap-whites">
            {LAYOUT.whites.map((midi) => {
              const hand = active.get(midi)
              return (
                <pianoParts.Key
                  key={midi}
                  value={String(midi)}
                  aria-label={displayNoteLabel(midi)}
                  className={`ap-key ap-white${hand ? ` is-active hand-${hand}` : ''}`}
                  onPointerDown={(e) => {
                    e.preventDefault()
                    pressPointer(midi)
                  }}
                  onPointerUp={() => releasePointer(midi)}
                  onPointerCancel={() => releasePointer(midi)}
                  onPointerLeave={() => releasePointer(midi)}
                  onClick={(e) => {
                    if (e.detail !== 0) e.preventDefault()
                  }}
                >
                  <span className="ap-inlay" aria-hidden="true">
                    {midi % 12 === 0 && <span className="ap-label">{displayNoteLabel(midi)}</span>}
                  </span>
                </pianoParts.Key>
              )
            })}
          </div>
          <div className="ap-blacks">
            {LAYOUT.blacks.map(({ midi, leftPct, widthPct }) => {
              const hand = active.get(midi)
              return (
                <pianoParts.Key
                  key={midi}
                  value={String(midi)}
                  aria-label={displayNoteLabel(midi)}
                  className={`ap-key ap-black${hand ? ` is-active hand-${hand}` : ''}`}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  onPointerDown={(e) => {
                    e.preventDefault()
                    pressPointer(midi)
                  }}
                  onPointerUp={() => releasePointer(midi)}
                  onPointerCancel={() => releasePointer(midi)}
                  onPointerLeave={() => releasePointer(midi)}
                  onClick={(e) => {
                    if (e.detail !== 0) e.preventDefault()
                  }}
                >
                  <span className="ap-inlay" aria-hidden="true" />
                </pianoParts.Key>
              )
            })}
          </div>
        </pianoParts.Root>
      </section>
    </div>
  )
}
