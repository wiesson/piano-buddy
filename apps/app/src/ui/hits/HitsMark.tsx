import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { t } from '@piano/core/i18n'
import { monthKey, notesKey, sha256 } from '@piano/core/music/hits'
import type { NormalizedPiece } from '../piano/agentPiano'
import { api } from '../../../../../convex/_generated/api'
import { hitsAvailable, myDevice } from './hitsApi'

let device: Promise<string> | undefined

function Mark({ piece }: { piece: NormalizedPiece }) {
  const [ids, setIds] = useState<{ device: string; notes: string }>()
  useEffect(() => {
    let cancelled = false
    device ??= myDevice()
    void Promise.all([device, sha256(notesKey(piece))]).then(([d, notes]) => {
      if (!cancelled) setIds({ device: d, notes })
    })
    return () => {
      cancelled = true
    }
  }, [piece])
  // Alle Zeilen fragen mit denselben Argumenten: Convex hält dafür nur ein Abo
  const mine = useQuery(api.hits.mine, ids ? { month: monthKey(), device: ids.device } : 'skip')
  const entry = ids && mine?.find((e) => e.notesHash === ids.notes)
  if (!entry) return null
  return (
    <Link to="/piano/hits" hash={`hit-${entry.id}`} className="hits-mark" aria-label={t.hits.markLabel(entry.votes)}>
      {t.hits.mark(entry.votes)}
    </Link>
  )
}

/** In der Stückliste: „♪ Hits · 3 +1“, wenn das Stück in diesem Monat dabei ist; führt zum Eintrag. */
export function HitsMark({ piece }: { piece: NormalizedPiece }) {
  return hitsAvailable() ? <Mark piece={piece} /> : null
}
