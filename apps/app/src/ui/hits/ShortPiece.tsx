import { useEffect } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { t } from '@piano/core/i18n'
import { toast } from '@piano/ui/shared/Toaster'
import { api } from '../../../../../convex/_generated/api'

/** Holt den Code zur kurzen ID und gibt ihn an /app/piano weiter, das ihn wie einen langen Link öffnet. */
function Resolve({ id }: { id: string }) {
  const navigate = useNavigate()
  const piece = useQuery(api.hits.piece, { id })
  useEffect(() => {
    if (piece === undefined) return
    if (piece === null) toast(t.hits.notFound, { type: 'error' })
    void navigate({ href: piece ? `/piano?s=${piece.code}` : '/piano', replace: true })
  }, [piece, navigate])
  // Antwortet Convex nicht, steht niemand vor einer leeren Seite: nach ein paar Sekunden zum Klavier
  useEffect(() => {
    if (piece !== undefined) return
    const timer = window.setTimeout(() => {
      toast(t.hits.offline, { type: 'error' })
      void navigate({ to: '/piano', replace: true })
    }, 8000)
    return () => window.clearTimeout(timer)
  }, [piece, navigate])
  return <div className="piano-page hits-resolving" aria-busy="true" />
}

export function ShortPiece({ id, synced }: { id: string; synced: boolean }) {
  const navigate = useNavigate()
  useEffect(() => {
    if (!synced) void navigate({ to: '/piano', replace: true })
  }, [synced, navigate])
  return synced ? <Resolve id={id} /> : null
}
