import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Link, useCanGoBack, useNavigate } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@ui-sdk/react/menu'
import { registerTools } from '@ui-sdk/react/agent'
import { createParts } from '@ui-sdk/react/primitive'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import { Toggle } from '@ui-sdk/react/toggle'
import { audioContext, getPiano, holdNote, playNote, setVoice, stopAll, type Voice } from '@piano/core/audio/audio'
import { t } from '@piano/core/i18n'
import { ShareError, cleanField, decodePiece, encodePiece, encodePieceRaw, parseHandle } from '@piano/core/music/pianoShare'
import { displayNoteLabel } from '@piano/core/i18n/noteNames'
import { agentEntry, monthKey } from '@piano/core/music/hits'
import { AppBar } from '@piano/ui/shared/AppBar'
import { toast } from '@piano/ui/shared/Toaster'
import { BackIcon, MoreIcon, RestartIcon } from '@piano/ui/shared/icons'
import { usePrefersLight } from '@piano/ui/shared/usePrefersLight'
import { useThemeColor } from '@piano/ui/shared/useThemeColor'
import { sinkAgent } from '../sink/sinkAgent'
import { PIANO_HI, PIANO_LO, agentPiano, type NormalizedPiece } from './agentPiano'
import { CopyIcon, PauseIcon, PlayIcon, ShareIcon } from './pianoIcons'
import {
  LIBRARY_REMOTE_EVENT,
  findPiece,
  isOwnPiece,
  loadLibrary,
  markDeleted,
  saveLibrary,
  setPieceFields,
  titleKey,
  upsertPiece,
  type LibraryPiece,
} from './pieces'
import { ShareDialog, shareUrl, type EntryState, type ShareFields } from './ShareDialog'
import { Keyboard } from '../shared/keyboard/Keyboard'
import type { KeyHand } from '../shared/keyboard/keyboardCanvas'
import { inBrowserTab, cameFromSite } from '../shared/browserTab'
import { HitsBadge } from '../hits/HitsBadge'
import { HitsMark } from '../hits/HitsMark'
import { cachedShort, failureText, hitsAvailable, readJoin, shareShort, submitCode } from '../hits/hitsApi'
import '../../styles/piano.css'

const pianoParts = createParts(agentPiano, { root: 'div' })

/** Früher drei Klänge unter 'piano.voice'; jetzt ein Schalter, Standard ist Bühne. */
const CONCERT_KEY = 'piano.concert'
const OLD_VOICE_KEY = 'piano.voice'
const LAST_KEY = 'piano.last'
const LOOP_KEY = 'piano.loop'
const HANDLE_KEY = 'piano.xHandle'
const LEAD_SEC = 0.12

type Clock = { startMs: number; spb: number; total: number }

type PrimaryKind = 'play' | 'pause' | 'resume' | 'again'

const PRIMARY_FACES: { kind: PrimaryKind; label: string; icon: ReactElement }[] = [
  { kind: 'play', label: t.piano.play, icon: <PlayIcon /> },
  { kind: 'pause', label: t.piano.pause, icon: <PauseIcon /> },
  { kind: 'resume', label: t.piano.resume, icon: <PlayIcon /> },
  { kind: 'again', label: t.piano.again, icon: <RestartIcon /> },
]

function hasWebMCP(): boolean {
  if (typeof document === 'undefined') return false
  const doc = document as Document & { modelContext?: { registerTool?: unknown } }
  return typeof doc.modelContext?.registerTool === 'function'
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // privater Modus: gilt bis zum Neuladen
  }
}

function initialVoice(): Voice {
  return readStored(CONCERT_KEY) === '1' ? 'deep' : 'stage'
}

function clockLabel(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Blendet die Liste oben und unten nur dann weich aus, wenn dort wirklich mehr steht. */
function useScrollFade(itemCount: number) {
  const ref = useRef<HTMLUListElement>(null)
  const [fade, setFade] = useState({ top: false, bottom: false })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      const top = el.scrollTop > 1
      const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1
      setFade((f) => (f.top === top && f.bottom === bottom ? f : { top, bottom }))
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      ro.disconnect()
    }
  }, [itemCount])
  return [ref, fade] as const
}

function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
}

type CachedLink = { key: string; url: string }

// Ein geteiltes Stück behält den Handle dessen, für den es geschrieben wurde; eigene Stücke tragen den eigenen.
function handleOf(piece: LibraryPiece, ownHandle: string): string | undefined {
  return (piece.imported ? parseHandle(piece.handle) : parseHandle(ownHandle)) || undefined
}

function linkKey(piece: LibraryPiece, handle: string | undefined): string {
  return JSON.stringify([piece.savedAt, piece.model ?? '', handle ?? ''])
}

function totalBeats(piece: NormalizedPiece): number {
  return piece.notes.reduce((max, n) => Math.max(max, n.beat + n.dur), 0)
}

function lengthSec(piece: NormalizedPiece): number {
  return (totalBeats(piece) * 60) / piece.bpm
}

function lengthLabel(piece: NormalizedPiece): string {
  return clockLabel(Math.round(lengthSec(piece)))
}

export function PianoPage() {
  const paper = usePrefersLight()
  useThemeColor(paper ? '#f6eedf' : '#241a17')

  const [playing, setPlaying] = useState(false)
  const [paused, setPaused] = useState(false)
  const [loop, setLoopState] = useState(() => readStored(LOOP_KEY) === '1')
  const [title, setTitle] = useState('')
  const [bpm, setBpm] = useState(90)
  const [lastPlayed, setLastPlayed] = useState('')
  const [summary, setSummary] = useState('')
  const [length, setLength] = useState(0)
  const [audioState, setAudioState] = useState<'idle' | 'suspended' | 'running'>('idle')
  const [active, setActive] = useState<Map<number, KeyHand>>(() => new Map())
  const [progress, setProgress] = useState(0)
  const [library, setLibrary] = useState<LibraryPiece[]>(() => (typeof window === 'undefined' ? [] : loadLibrary()))
  const [links, setLinks] = useState<Map<string, CachedLink>>(() => new Map())
  const [lastTitle, setLastTitle] = useState<string | null>(() => readStored(LAST_KEY))
  const [voice, setVoiceState] = useState<Voice>(initialVoice)
  const [notice, setNotice] = useState('')
  const [highlight, setHighlight] = useState<string | null>(null)
  const [ownHandle, setOwnHandle] = useState(() => parseHandle(readStored(HANDLE_KEY) ?? ''))
  const [share, setShare] = useState<{ id: string; session: number; open: boolean } | null>(null)
  const [listRef, fade] = useScrollFade(library.length)
  const [promptShown, setPromptShown] = useState(false)
  const [sharedFresh, setSharedFresh] = useState(false)

  const timersRef = useRef<number[]>([])
  const rafRef = useRef(0)
  const runIdRef = useRef(0)
  const countsRef = useRef<Map<number, { count: number; hand: KeyHand }>>(new Map())
  const heldRef = useRef<Map<number, () => void>>(new Map())
  const libraryRef = useRef(library)
  const linksRef = useRef(links)
  const ownHandleRef = useRef(ownHandle)
  const [submission, setSubmission] = useState('')
  const navigate = useNavigate()
  const shareReturnRef = useRef<HTMLElement | null>(null)
  const noticeTimerRef = useRef(0)
  const currentRef = useRef<NormalizedPiece | null>(null)
  const clockRef = useRef<Clock | null>(null)
  const pausedAtRef = useRef<number | null>(null)
  const playingRef = useRef(false)
  const loopRef = useRef(loop)
  const voiceRef = useRef(voice)
  const lastTitleRef = useRef<string | null>(lastTitle)
  libraryRef.current = library
  linksRef.current = links
  ownHandleRef.current = ownHandle
  loopRef.current = loop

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

  const flash = useCallback((text: string) => {
    setNotice(text)
    window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(() => setNotice(''), 2600)
  }, [])

  useEffect(() => {
    voiceRef.current = voice
    setVoice(voice)
    writeStored(CONCERT_KEY, voice === 'deep' ? '1' : '0')
    void getPiano().load.catch(() => {})
  }, [voice])

  useEffect(() => {
    try {
      localStorage.removeItem(OLD_VOICE_KEY)
    } catch {
      // egal
    }
  }, [])

  useEffect(() => writeStored(LOOP_KEY, loop ? '1' : '0'), [loop])

  useEffect(() => () => setVoice('grand'), [])

  useEffect(() => {
    const ctx = audioContext()
    const update = () => setAudioState(ctx.state === 'running' ? 'running' : 'suspended')
    update()
    ctx.addEventListener('statechange', update)
    return () => {
      ctx.removeEventListener('statechange', update)
    }
  }, [])

  // Browser geben Ton erst nach einer Geste frei: der erste Tipp irgendwo auf der Seite reicht.
  useEffect(() => {
    if (audioState === 'running') return
    const unlock = () => enableAudio()
    window.addEventListener('pointerdown', unlock, { capture: true })
    window.addEventListener('keydown', unlock, { capture: true })
    return () => {
      window.removeEventListener('pointerdown', unlock, { capture: true })
      window.removeEventListener('keydown', unlock, { capture: true })
    }
  }, [audioState, enableAudio])

  useEffect(() => saveLibrary(library), [library])

  // Der Abgleich mit dem Profil hat Stücke anderer Geräte übernommen: neu laden
  useEffect(() => {
    const reload = () => {
      const pieces = loadLibrary()
      libraryRef.current = pieces
      setLibrary(pieces)
    }
    window.addEventListener(LIBRARY_REMOTE_EVENT, reload)
    return () => window.removeEventListener(LIBRARY_REMOTE_EVENT, reload)
  }, [])

  // Kurze Links rechnen im Hintergrund; bis dahin (und für einen veralteten Stand) gilt der rohe Link.
  useEffect(() => {
    let cancelled = false
    const wanted = library.map((p) => {
      const handle = handleOf(p, ownHandle)
      return { piece: p, handle, key: linkKey(p, handle) }
    })
    const stale = wanted.filter((w) => linksRef.current.get(w.piece.id)?.key !== w.key)
    void Promise.allSettled(
      stale.map(async ({ piece, handle, key }) => {
        const url = shareUrl(await encodePiece({ ...piece, handle }))
        return [piece.id, { key, url }] as const
      }),
    ).then((results) => {
      if (cancelled) return
      setLinks((prev) => {
        const next = new Map<string, CachedLink>()
        for (const w of wanted) {
          const kept = prev.get(w.piece.id)
          if (kept?.key === w.key) next.set(w.piece.id, kept)
        }
        for (const r of results) if (r.status === 'fulfilled') next.set(r.value[0], r.value[1])
        return next
      })
    })
    return () => {
      cancelled = true
    }
  }, [library, ownHandle])

  // Geteilter Link: ?s=… (oder der ältere Anker #s=…) wird ein Stück der eigenen Liste, die Adresse wird wieder kurz.
  useEffect(() => {
    const open = () => {
      const code =
        new URLSearchParams(window.location.search).get('s') ?? /^#s=([A-Za-z0-9_-]+)$/.exec(window.location.hash)?.[1]
      if (!code) return
      window.history.replaceState(window.history.state, '', window.location.pathname)
      decodePiece(code, t.piano.untitled).then(
        (piece) => {
          const { pieces, saved } = upsertPiece(libraryRef.current, { ...piece, imported: true })
          libraryRef.current = pieces
          setLibrary(pieces)
          setHighlight(titleKey(saved.title))
          setTitle(saved.title)
          setBpm(piece.bpm)
          setLength(lengthSec(piece))
          setSummary(t.piano.sharedMeta(lengthLabel(piece)))
          lastTitleRef.current = saved.title
          setLastTitle(saved.title)
          setLastPlayed(`Shared via link · ${lengthLabel(piece)} · not played yet`)
          setSharedFresh(true)
        },
        (err: unknown) => flash(t.piano.linkError[err instanceof ShareError ? err.code : 'invalid']),
      )
    }
    open()
    window.addEventListener('hashchange', open)
    return () => window.removeEventListener('hashchange', open)
  }, [flash])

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

  const setKeyLit = useCallback((midi: number, on: boolean, hand: KeyHand) => {
    const cur = countsRef.current.get(midi)
    if (on) {
      countsRef.current.set(midi, { count: (cur?.count ?? 0) + 1, hand })
    } else if (cur) {
      if (cur.count <= 1) countsRef.current.delete(midi)
      else countsRef.current.set(midi, { count: cur.count - 1, hand: cur.hand })
    }
    setActive(() => {
      const next = new Map<number, KeyHand>()
      for (const [m, info] of countsRef.current) next.set(m, info.hand)
      return next
    })
  }, [])

  const halt = useCallback(() => {
    runIdRef.current += 1
    clearTimers()
    stopAll()
    for (const release of heldRef.current.values()) release()
    heldRef.current.clear()
    countsRef.current.clear()
    setActive(new Map())
  }, [clearTimers])

  const stop = useCallback(() => {
    halt()
    clockRef.current = null
    pausedAtRef.current = null
    playingRef.current = false
    setPlaying(false)
    setPaused(false)
    setProgress(0)
  }, [halt])

  useEffect(() => () => stop(), [stop])

  const flashKey = useCallback(
    (midi: number, ms: number, hand: KeyHand = 'R') => {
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

  const currentBeat = useCallback(() => {
    const clock = clockRef.current
    if (!clock) return pausedAtRef.current ?? 0
    const beat = (performance.now() - clock.startMs) / 1000 / clock.spb
    return Math.max(0, Math.min(clock.total, beat))
  }, [])

  /**
   * Plant das Stück ab `fromBeat` auf der Audio-Uhr. Eine Note, die schon klingt, setzt mit ihrem
   * Rest ein, damit ein Klangwechsel oder Weiter keinen Bass verschluckt. `at` setzt den Startpunkt
   * auf der Audio-Uhr, damit die Schleife ohne Lücke anschließt.
   */
  const scheduleFrom = useCallback(
    (piece: NormalizedPiece, fromBeat: number, runId: number, at?: number) => {
      if (runIdRef.current !== runId) return
      const ctx = audioContext()
      const spb = 60 / piece.bpm
      const total = totalBeats(piece)
      const t0 = Math.max(at ?? 0, ctx.currentTime + 0.02, at === undefined ? ctx.currentTime + LEAD_SEC : 0)
      const startMs = performance.now() + (t0 - ctx.currentTime) * 1000 - fromBeat * spb * 1000
      clockRef.current = { startMs, spb, total }

      for (const n of piece.notes) {
        const end = n.beat + n.dur
        if (end <= fromBeat + 0.01) continue
        const begin = Math.max(n.beat, fromBeat)
        const rest = end - begin
        if (n.beat < fromBeat && rest < 0.25) continue
        const offset = (begin - fromBeat) * spb
        playNote(n.midi, Math.max(0.12, rest * spb * 0.94), t0 + offset, n.velocity)
        const delay = (t0 - ctx.currentTime + offset) * 1000
        const visDur = Math.max(120, rest * spb * 920)
        const hand: KeyHand = n.hand ?? 'R'
        timersRef.current.push(window.setTimeout(() => flashKey(n.midi, visDur, hand), Math.max(0, delay)))
      }

      const tick = () => {
        if (runIdRef.current !== runId || !clockRef.current) return
        const c = clockRef.current
        setProgress(Math.max(0, Math.min(1, (performance.now() - c.startMs) / (c.total * c.spb * 1000 || 1))))
        rafRef.current = requestAnimationFrame(tick)
      }
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(tick)

      const endAt = t0 + (total - fromBeat) * spb
      const untilEndMs = (endAt - ctx.currentTime) * 1000
      timersRef.current.push(
        window.setTimeout(() => {
          if (runIdRef.current !== runId) return
          if (loopRef.current) {
            scheduleFrom(piece, 0, runId, endAt)
            return
          }
          window.setTimeout(() => {
            if (runIdRef.current !== runId) return
            if (rafRef.current) cancelAnimationFrame(rafRef.current)
            clockRef.current = null
            playingRef.current = false
            setPlaying(false)
            setProgress(0)
          }, 400)
        }, Math.max(0, untilEndMs - 350)),
      )
    },
    [flashKey],
  )

  const startAt = useCallback(
    (piece: NormalizedPiece, fromBeat: number) => {
      const runId = ++runIdRef.current
      syncAudioState()
      currentRef.current = piece
      pausedAtRef.current = null
      playingRef.current = true
      setPlaying(true)
      setPaused(false)
      const go = () => scheduleFrom(piece, fromBeat, runId)
      void getPiano().load.then(go, go)
    },
    [scheduleFrom, syncAudioState],
  )

  const savePiece = useCallback((piece: NormalizedPiece) => {
    const { pieces } = upsertPiece(libraryRef.current, piece)
    libraryRef.current = pieces
    lastTitleRef.current = piece.title
    setLibrary(pieces)
  }, [])

  const handlePlayPiece = useCallback(
    (piece: NormalizedPiece, save = false) => {
      stop()
      if (save) savePiece(piece)
      setTitle(piece.title)
      setBpm(piece.bpm)
      setLength(lengthSec(piece))
      setSummary(t.piano.pieceMeta(lengthLabel(piece), piece.bpm, piece.notes.length))
      setHighlight(titleKey(piece.title))
      lastTitleRef.current = piece.title
      setLastTitle(piece.title)
      writeStored(LAST_KEY, piece.title)
      setLastPlayed(`${piece.title} · ${piece.notes.length} notes · ${piece.bpm} BPM`)
      startAt(piece, 0)
    },
    [savePiece, startAt, stop],
  )

  const pause = useCallback(() => {
    if (!playingRef.current || !currentRef.current) return false
    const beat = currentBeat()
    halt()
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    clockRef.current = null
    pausedAtRef.current = beat
    playingRef.current = false
    setPlaying(false)
    setPaused(true)
    return true
  }, [currentBeat, halt])

  const resume = useCallback(() => {
    const piece = currentRef.current
    const from = pausedAtRef.current
    if (!piece || from === null) return false
    startAt(piece, from)
    return true
  }, [startAt])

  const changeVoice = useCallback(
    (next: Voice) => {
      if (next === voiceRef.current) return
      const piece = currentRef.current
      const wasPlaying = playingRef.current && piece
      const beat = currentBeat()
      if (wasPlaying) halt()
      voiceRef.current = next
      setVoice(next)
      setVoiceState(next)
      if (wasPlaying) startAt(piece, beat)
    },
    [currentBeat, halt, startAt],
  )

  const setLoop = useCallback((on: boolean) => {
    loopRef.current = on
    setLoopState(on)
  }, [])

  // Leertaste: Pause und Weiter wie bei einem Player, außer beim Tippen oder auf einer Taste.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return
      if (isTextField(e.target)) return
      if (e.target instanceof HTMLElement && e.target.closest('.keyboard, [role="dialog"]')) return
      if (!playingRef.current && pausedAtRef.current === null) return
      e.preventDefault()
      if (playingRef.current) pause()
      else resume()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [pause, resume])

  const findInLibrary = useCallback((name: string) => findPiece(libraryRef.current, name), [])

  const deletePiece = useCallback(
    (name: string) => {
      const piece = findPiece(libraryRef.current, name)
      if (!piece) return false
      const pieces = libraryRef.current.filter((p) => p.id !== piece.id)
      libraryRef.current = pieces
      setLibrary(pieces)
      markDeleted(piece)
      flash(t.piano.removed(piece.title))
      return true
    },
    [flash],
  )

  const updatePiece = useCallback((id: string, fields: { model?: string; handle?: string }) => {
    const pieces = setPieceFields(libraryRef.current, id, fields)
    libraryRef.current = pieces
    setLibrary(pieces)
    return pieces.find((p) => p.id === id)
  }, [])

  // Ein Agent nennt beim Teilen sein Modell; es bleibt am Stück, damit der Teilen-Dialog es zeigt.
  const linkFor = useCallback(
    (name: string | undefined, model: string | undefined) => {
      const target = name ?? lastTitleRef.current ?? currentRef.current?.title
      let piece = target ? findPiece(libraryRef.current, target) : undefined
      if (!piece) return undefined
      if (model && model !== piece.model) piece = updatePiece(piece.id, { model }) ?? piece
      const handle = handleOf(piece, ownHandleRef.current)
      // Der Kurzlink entsteht im Hintergrund; bis er da ist, gilt der lange
      const raw = encodePieceRaw({ ...piece, handle })
      if (hitsAvailable()) void shareShort(raw)
      const short = cachedShort(raw)
      if (short) return short
      const cached = linksRef.current.get(piece.id)
      return cached?.key === linkKey(piece, handle) ? cached.url : shareUrl(raw)
    },
    [updatePiece],
  )

  /** Song des Monats für Agenten: reicht ein eigenes Stück ein, mit Handle nur, wenn der Agent einen nennt; gibt den Satz zurück. */
  const submitToHits = useCallback(
    async (piece: LibraryPiece, handle: string | undefined): Promise<{ ok: boolean; message: string }> => {
      if (!isOwnPiece(piece)) {
        toast(t.hits.imported, { type: 'error' })
        return { ok: false, message: `Not submitted: "${piece.title}" is built in or came from someone else’s link. Only your own pieces can be submitted.` }
      }
      const r = await submitCode(encodePieceRaw({ ...piece, handle }))
      if (!r.ok) {
        toast(failureText(r.reason), { type: 'error' })
        return { ok: false, message: `Not submitted: ${failureText(r.reason)}` }
      }
      // Um Mitternacht am Monatsende kann der Server schon im nächsten Monat sein: dann genau dorthin
      const search = r.month === monthKey() ? {} : { m: r.month }
      toast(r.already ? t.hits.already : t.hits.submitted(t.hits.month(r.month)), {
        action: { label: t.hits.badge, onAction: () => void navigate({ to: '/piano/hits', search }) },
      })
      const board = `${window.location.origin}${import.meta.env.BASE_URL}piano/hits`
      return {
        ok: true,
        message: `${r.already ? 'Already submitted' : 'Submitted'} "${piece.title}" for Song of the Month ${r.month}: ${r.url} · Leaderboard: ${board}`,
      }
    },
    [navigate],
  )

  const submitForAgent = useCallback(
    (name: string | undefined, model: string | undefined, xHandle: unknown) => {
      // Der Schalter im Teilen-Dialog gilt auch hier; den gespeicherten Handle der Person nimmt ein Agent nie mit
      const allowed = agentEntry(readJoin(), xHandle)
      if (!allowed.ok) {
        throw new Error(
          allowed.reason === 'off'
            ? 'Not submitted: the person switched Song of the Month off in the Share dialog. Only they can switch it on.'
            : 'xHandle must be an X handle like @wiesson or x.com/wiesson. Leave it out if there is none.',
        )
      }
      const target = name ?? lastTitleRef.current ?? currentRef.current?.title
      let piece = target ? findPiece(libraryRef.current, target) : undefined
      if (!piece) return undefined
      if (model && model !== piece.model) piece = updatePiece(piece.id, { model }) ?? piece
      setSubmission(`Submitting "${piece.title}" …`)
      void submitToHits(piece, allowed.handle).then((r) => setSubmission(r.message))
      return `Submitting "${piece.title}" for Song of the Month. Read the result from the snapshot field "submission" in a moment.`
    },
    [submitToHits, updatePiece],
  )

  const openShare = useCallback((piece: LibraryPiece, from: HTMLElement) => {
    shareReturnRef.current = from
    setShare((prev) => ({ id: piece.id, session: (prev?.session ?? 0) + 1, open: true }))
  }, [])

  // Nur was im Dialog geändert wurde: Ein Modell, das ein Agent inzwischen gesetzt hat, bleibt stehen.
  const commitShare = useCallback(
    (piece: LibraryPiece, fields: ShareFields) => {
      const current = libraryRef.current.find((p) => p.id === piece.id)
      if (!current) return
      const model = fields.model === undefined ? undefined : cleanField(fields.model)
      // Ein halb getippter oder falscher Handle löscht den gespeicherten nicht; nur ein leeres Feld tut das
      const typed = fields.handle === undefined ? undefined : parseHandle(fields.handle)
      const handle = typed === '' && fields.handle?.trim() !== '' ? undefined : typed
      const changes: { model?: string; handle?: string } = {}
      if (model !== undefined && model !== (current.model ?? '')) changes.model = model
      if (current.imported && handle !== undefined && handle !== (current.handle ?? '')) changes.handle = handle
      if (Object.keys(changes).length > 0) updatePiece(current.id, changes)
      if (current.imported || handle === undefined) return
      if (handle !== ownHandleRef.current) {
        ownHandleRef.current = handle
        setOwnHandle(handle)
        writeStored(HANDLE_KEY, handle)
      }
    },
    [updatePiece],
  )

  // Teilen eines eigenen Stücks stellt es in den Song des Monats; der Dialog hat die Felder schon gespeichert.
  const enterShared = useCallback(async (piece: LibraryPiece, fields: ShareFields): Promise<EntryState | undefined> => {
    const current = libraryRef.current.find((p) => p.id === piece.id)
    if (!current || !isOwnPiece(current)) return undefined
    // Derselbe Handle wie im Link, den der Dialog gerade zeigt
    const handle = fields.handle === undefined ? handleOf(current, ownHandleRef.current) : parseHandle(fields.handle) || undefined
    const r = await submitCode(encodePieceRaw({ ...current, handle }))
    if (r.ok) return 'entered'
    // Am Tageslimit ist das Stück trotzdem geteilt; nur der Eintrag fehlt. Der Dialog sagt es leise.
    if (r.reason === 'rate' || r.reason === 'duplicate') return r.reason
    return 'failed'
  }, [])

  const replay = useCallback(() => {
    const piece = (lastTitle && findPiece(libraryRef.current, lastTitle)) || libraryRef.current[0]
    if (piece) handlePlayPiece(piece)
  }, [handlePlayPiece, lastTitle])

  useEffect(() => {
    if (playing) setSharedFresh(false)
  }, [playing])

  const sharedPiece = share ? library.find((p) => p.id === share.id) : undefined

  const primary: { kind: PrimaryKind; label: string; run: () => unknown; disabled: boolean } = playing
    ? { kind: 'pause', label: t.piano.pause, run: pause, disabled: false }
    : paused
      ? { kind: 'resume', label: t.piano.resume, run: resume, disabled: false }
      : sharedFresh
        ? { kind: 'play', label: t.piano.play, run: replay, disabled: library.length === 0 }
        : { kind: 'again', label: t.piano.again, run: replay, disabled: library.length === 0 }
  const hero = sharedFresh && !playing && !paused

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

  const playKey = useCallback(
    (midi: number) => {
      pressPointer(midi)
      return () => releasePointer(midi)
    },
    [pressPointer, releasePointer],
  )

  const activeLabels = useMemo(
    () => [...active.keys()].sort((a, b) => a - b).map(displayNoteLabel).join(' '),
    [active],
  )

  useEffect(() => {
    if (!highlight) return
    const row = listRef.current?.querySelector<HTMLElement>('[aria-current="true"]')
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    row?.scrollIntoView({ block: 'nearest', behavior: smooth ? 'smooth' : 'auto' })
  }, [highlight, playing, listRef])

  // Titel und Beschreibung in der Sprache der App; piano.html liefert sie für Vorschauen auf Englisch
  useEffect(() => {
    const prevTitle = document.title
    let meta = document.querySelector<HTMLMetaElement>('meta[name="description"]')
    const created = !meta
    if (!meta) {
      meta = document.createElement('meta')
      meta.name = 'description'
      document.head.appendChild(meta)
    }
    const prevDescription = meta.content
    document.title = t.piano.metaTitle
    meta.content = t.piano.metaDescription
    return () => {
      document.title = prevTitle
      if (created) meta.remove()
      else meta.content = prevDescription
    }
  }, [])

  const copyPrompt = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(t.piano.aiPrompt)
      setPromptShown(false)
      flash(t.piano.aiCopied)
    } catch {
      setPromptShown(true)
    }
  }, [flash])

  const libraryLabel = useMemo(() => library.map((p) => p.title).join(' · '), [library])

  const webmcp = hasWebMCP()
  // Direkt von der Website hierher gekommen (Klavier öffnen) und im Browser-Tab: Zurück führt
  // dorthin. Wer in der App hierher navigiert ist oder die App installiert hat, landet in der App.
  const canGoBack = useCanGoBack()
  const [fromSite] = useState(() => inBrowserTab() && cameFromSite())
  const backToSite = fromSite && !canGoBack

  return (
    <div className={`piano-page${paper ? ' paper' : ''}`}>
      <AppBar
        left={
          backToSite ? (
            <a href="/#ai" className="icon-button" aria-label={t.piano.backToSite}>
              <BackIcon />
            </a>
          ) : (
            <Link to="/" className="icon-button" aria-label={t.practice.back}>
              <BackIcon />
            </Link>
          )
        }
        title={<span className="appbar-text">Piano</span>}
        right={<HitsBadge />}
      />

      <main className="piano-stage">
        <div className="piano-status">
          <span className={`piano-badge${webmcp ? ' ready' : ''}`}>
            {t.piano.badge(webmcp)}
          </span>
          <h2 className="piano-title" aria-live="polite">{title || t.piano.ready}</h2>
          <p className="piano-meta">
            {playing || paused ? (
              <>
                {paused ? t.piano.paused : `${bpm} BPM`} ·{' '}
                {clockLabel(Math.min(progress * length, Math.round(length)))} / {clockLabel(Math.round(length))}
              </>
            ) : (
              summary || `${displayNoteLabel(PIANO_LO)}–${displayNoteLabel(PIANO_HI)}`
            )}
          </p>
          <p className="piano-live" aria-hidden="true">
            {playing ? '' : activeLabels || (paused ? t.piano.resumeHint : '')}
          </p>
          <div className="piano-progress" aria-hidden="true">
            <span className="piano-progress-fill" style={{ transform: `scaleX(${playing || paused ? progress : 0})` }} />
          </div>
          <div className="piano-controls">
            <Button
              className={hero ? 'piano-btn piano-btn-primary piano-btn-hero' : 'piano-btn piano-btn-primary'}
              aria-label={primary.label}
              disabled={primary.disabled}
              onClick={() => void primary.run()}
            >
              {/* Alle Zustände liegen übereinander: Der Knopf ist so breit wie der längste, beim Wechsel springt nichts */}
              {PRIMARY_FACES.map((face) => (
                <span
                  key={face.kind}
                  className="piano-btn-face"
                  data-active={face.kind === primary.kind || undefined}
                  aria-hidden="true"
                >
                  {face.icon}
                  {face.label}
                </span>
              ))}
            </Button>
            <Button className="piano-btn" aria-label={t.piano.stop} disabled={!playing && !paused} onClick={stop}>
              {t.piano.stop}
            </Button>
            <Toggle className="piano-btn piano-loop" aria-label={t.piano.loop} pressed={loop} onPressedChange={setLoop}>
              {t.piano.loop}
            </Toggle>
            <label className="piano-concert">
              <Switch
                className="piano-switch"
                aria-label={t.piano.concert}
                checked={voice === 'deep'}
                onCheckedChange={(on) => changeVoice(on ? 'deep' : 'stage')}
              >
                <SwitchThumb className="piano-switch-thumb" />
              </Switch>
              <span aria-hidden="true">{t.piano.concert}</span>
            </label>
          </div>
          <div className="piano-aside">
            {audioState !== 'running' && (
              <button type="button" className="piano-unlock" onClick={enableAudio}>
                {t.piano.soundOff}
              </button>
            )}
            <p className="piano-notice" role="status">
              {notice}
            </p>
          </div>
        </div>

        <section className="piano-library" aria-labelledby="piano-library-title">
          <div className="piano-library-head">
            <h3 id="piano-library-title" className="piano-library-title">
              {t.piano.pieces}
            </h3>
            <Button className="piano-btn piano-btn-sm piano-btn-quiet piano-ai" onClick={() => void copyPrompt()}>
              <CopyIcon />
              {t.piano.aiHint}
            </Button>
          </div>
          {promptShown && (
            <textarea
              className="piano-link piano-prompt"
              readOnly
              value={t.piano.aiPrompt}
              aria-label={t.piano.aiPromptLabel}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onBlur={() => setPromptShown(false)}
            />
          )}
          {library.length > 0 && (
            <ul
              ref={listRef}
              className="piano-library-list"
              data-fade-top={fade.top || undefined}
              data-fade-bottom={fade.bottom || undefined}
            >
              {library.map((piece) => {
                const isCurrent = highlight === titleKey(piece.title)
                return (
                  <li
                    key={piece.id}
                    className={`piano-piece${isCurrent ? ' is-current' : ''}${isCurrent && playing ? ' is-playing' : ''}`}
                    aria-current={isCurrent || undefined}
                  >
                    <div className="piano-piece-text">
                      <span className="piano-piece-title">{piece.title}</span>
                      <span className="piano-piece-meta">
                        {t.piano.pieceMeta(lengthLabel(piece), piece.bpm, piece.notes.length)}
                        <HitsMark piece={piece} />
                      </span>
                    </div>
                    <div className="piano-piece-actions">
                      <Button
                        className="piano-icon-btn"
                        aria-label={t.piano.playLabel(piece.title)}
                        onClick={() => handlePlayPiece(piece)}
                      >
                        <PlayIcon />
                      </Button>
                      <Button
                        className="piano-icon-btn"
                        aria-label={t.piano.shareLabel(piece.title)}
                        onClick={(e) => openShare(piece, e.currentTarget)}
                      >
                        <ShareIcon />
                      </Button>
                      <Menu>
                        <MenuTrigger className="piano-icon-btn" aria-label={t.piano.actionsLabel(piece.title)}>
                          <MoreIcon />
                        </MenuTrigger>
                        <MenuContent className="piano-menu" align="end">
                          <MenuItem
                            value="delete"
                            destructive
                            className="piano-menu-item piano-menu-item-danger"
                            data-agent-confirm={t.piano.removeConfirm(piece.title)}
                            onSelect={() => deletePiece(piece.title)}
                          >
                            {t.piano.remove}
                          </MenuItem>
                        </MenuContent>
                      </Menu>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      </main>

      <ShareDialog
        piece={sharedPiece}
        open={Boolean(share?.open && sharedPiece)}
        session={share?.session ?? 0}
        handle={ownHandle}
        finalFocus={() => shareReturnRef.current}
        onOpenChange={(open) => setShare((prev) => (prev ? { ...prev, open } : prev))}
        onCommit={commitShare}
        onEnter={enterShared}
      />

      <section className="piano-dock">
        <pianoParts.Root
          className="piano-keys"
          aria-label="Piano"
          range={`${displayNoteLabel(PIANO_LO)}–${displayNoteLabel(PIANO_HI)} (${PIANO_LO}–${PIANO_HI})`}
          playing={playing}
          paused={paused}
          loop={loop}
          title={title}
          bpm={bpm}
          activeNotes={activeLabels}
          lastPlayed={lastPlayed}
          audioState={audioState}
          library={libraryLabel}
          onPlayNote={handlePlayNote}
          onPlayChord={handlePlayChord}
          onPlayPiece={handlePlayPiece}
          onFindPiece={findInLibrary}
          onSavePiece={savePiece}
          onDeletePiece={deletePiece}
          onShareLink={linkFor}
          onSubmitPiece={submitForAgent}
          submission={submission}
          onPause={pause}
          onResume={resume}
          onLoop={setLoop}
          onStop={stop}
        >
          <Keyboard
            className="piano-keyboard"
            lo={PIANO_LO}
            hi={PIANO_HI}
            lit={active}
            label={t.practice.keyboard}
            paper={paper}
            onKey={playKey}
          />
        </pianoParts.Root>
      </section>
    </div>
  )
}
