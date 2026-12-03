import { useCallback, useEffect, useRef, useState } from 'react'
import { audioContext, getPiano, playNote, setVoice, stopAll } from '@piano/core/audio/audio'
import { decodePiece } from '@piano/core/music/pianoShare'

const LEAD_SEC = 0.12

/**
 * Spielt ein Stück aus der Rangliste an Ort und Stelle, mit demselben Klavier und derselben
 * Klangwahl (Konzert an/aus) wie /app/piano. Ein neues Stück beendet das laufende.
 */
export function usePreviewPlayer() {
  const [current, setCurrent] = useState<string | null>(null)
  const [progress, setProgress] = useState(0)
  const run = useRef(0)
  const raf = useRef(0)
  const endTimer = useRef(0)

  const stop = useCallback(() => {
    run.current += 1
    stopAll()
    cancelAnimationFrame(raf.current)
    window.clearTimeout(endTimer.current)
    setCurrent(null)
    setProgress(0)
  }, [])

  useEffect(() => {
    let concert = false
    try {
      concert = localStorage.getItem('piano.concert') === '1'
    } catch {
      // privater Modus
    }
    setVoice(concert ? 'deep' : 'stage')
    return () => {
      stop()
      setVoice('grand')
    }
  }, [stop])

  const play = useCallback(
    async (key: string, code: string) => {
      stop()
      const id = ++run.current
      setCurrent(key)
      const ctx = audioContext()
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {})
      let piece
      try {
        piece = await decodePiece(code)
        await getPiano().load.catch(() => {})
      } catch {
        if (run.current === id) setCurrent(null)
        return
      }
      if (run.current !== id) return
      const spb = 60 / piece.bpm
      const t0 = ctx.currentTime + LEAD_SEC
      for (const n of piece.notes) playNote(n.midi, Math.max(0.12, n.dur * spb * 0.94), t0 + n.beat * spb, n.velocity)
      const total = piece.notes.reduce((end, n) => Math.max(end, n.beat + n.dur), 0) * spb
      const start = performance.now() + LEAD_SEC * 1000
      const tick = () => {
        if (run.current !== id) return
        setProgress(Math.max(0, Math.min(1, (performance.now() - start) / (total * 1000 || 1))))
        raf.current = requestAnimationFrame(tick)
      }
      raf.current = requestAnimationFrame(tick)
      endTimer.current = window.setTimeout(() => {
        if (run.current !== id) return
        cancelAnimationFrame(raf.current)
        setCurrent(null)
        setProgress(0)
      }, (total + LEAD_SEC) * 1000 + 300)
    },
    [stop],
  )

  return { current, progress, play, stop }
}
