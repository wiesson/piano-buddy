import { Component, useEffect, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { api } from '../../../../convex/_generated/api'
import { store } from '@piano/core/sync/store'
import { mergeLibrary, unsyncedPieces, versionOf, type RemoteEntry } from '@piano/core/sync/libraryMerge'
import { useStoreVersion } from './hooks'
import {
  LIBRARY_LOCAL_EVENT,
  MAX_PIECES,
  clearDeleted,
  deletedPieces,
  isBuiltIn,
  loadLibrary,
  pushedVersions,
  saveLibrary,
  setPushedVersions,
  type LibraryPiece,
} from '../ui/piano/pieces'

const BATCH = 20

/**
 * Ein Fehler im Abgleich (etwa ein Backend ohne `pieces`, solange die App vor Convex ausgerollt
 * ist) darf die App nicht mitreißen: dann eben ohne Abgleich der Stücke.
 */
export class QuietBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(e: unknown) {
    console.warn('Abgleich der Stücke aus', e)
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

/**
 * Unsichtbar, neben SyncBridge: Stücke des KI-Klaviers ins Profil hochladen und die der anderen
 * Geräte übernehmen. Eigene MIDI-Dateien bleiben auf dem Gerät (pieceStore).
 */
export function PiecesSync() {
  useStoreVersion()
  const dev = store.device()
  const remote = useQuery(api.pieces.list, dev.registered ? { token: dev.token } : 'skip')
  const push = useMutation(api.pieces.push)
  const [changes, setChanges] = useState(0)
  const inflight = useRef(false)

  // Stand des Profils einmischen; was dabei hereinkommt, muss nicht zurück hochgeladen werden
  useEffect(() => {
    if (!remote) return
    const entries: RemoteEntry<LibraryPiece>[] = remote.map(({ pieceId, updatedAt, deletedAt, ...p }) => ({
      id: pieceId,
      version: updatedAt,
      deletedAt,
      piece: deletedAt !== undefined ? null : { ...p, id: pieceId, updatedAt },
    }))
    const { pieces, changed } = mergeLibrary(loadLibrary(), entries, deletedPieces(), MAX_PIECES)
    const pushed = { ...pushedVersions(dev.token) }
    for (const e of entries) if (e.deletedAt === undefined) pushed[e.id] = e.version
    setPushedVersions(dev.token, pushed)
    if (changed) saveLibrary(pieces, 'remote')
  }, [remote, dev.token])

  useEffect(() => {
    const bump = () => setChanges((n) => n + 1)
    window.addEventListener(LIBRARY_LOCAL_EVENT, bump)
    return () => window.removeEventListener(LIBRARY_LOCAL_EVENT, bump)
  }, [])

  // Erst hochladen, wenn der Stand des Profils da ist: sonst ginge eine ältere Fassung hoch, die gleich ersetzt wird
  const ready = dev.registered && remote !== undefined && remote !== null
  useEffect(() => {
    if (!ready) return
    const flush = async () => {
      if (inflight.current) return
      const pushed = pushedVersions(dev.token)
      const removed = Object.entries(deletedPieces()).map(([pieceId, at]) => ({ pieceId, at }))
      const pieces = unsyncedPieces(loadLibrary(), pushed, isBuiltIn)
      if (!removed.length && !pieces.length) return
      inflight.current = true
      try {
        const gone = removed.slice(0, BATCH)
        const batch = pieces.slice(0, BATCH - gone.length)
        await push({
          token: dev.token,
          removed: gone,
          pieces: batch.map(({ id, savedAt, updatedAt, title, bpm, notes, model, handle, imported }) => ({
            pieceId: id,
            title,
            bpm,
            notes,
            model,
            handle,
            imported,
            savedAt,
            updatedAt: updatedAt ?? savedAt,
          })),
        })
        // Auch übersprungene (ungültig, Profil voll) gelten als erledigt, sonst kämen sie bei jedem Lauf wieder
        const next = { ...pushedVersions(dev.token) }
        for (const p of batch) next[p.id] = versionOf(p)
        setPushedVersions(dev.token, next)
        clearDeleted(gone.map((g) => g.pieceId))
        if (gone.length + batch.length < removed.length + pieces.length) setChanges((n) => n + 1)
      } catch (e) {
        console.warn('Stücke hochladen', e)
      } finally {
        inflight.current = false
      }
    }
    void flush()
    const t = window.setInterval(flush, 15000)
    window.addEventListener('online', flush)
    return () => {
      clearInterval(t)
      window.removeEventListener('online', flush)
    }
  }, [ready, changes, dev.token, push])

  return null
}
