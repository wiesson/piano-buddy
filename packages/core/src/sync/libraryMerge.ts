/**
 * Abgleich der Stücke des KI-Klaviers zwischen Gerät und Profil (Convex `pieces`), ohne Speicher
 * und ohne Netz. Regeln wie auf dem Server: Die neuere Fassung gewinnt, ein Löschen gewinnt
 * gegen alles, was nicht neuer ist.
 */

export type SyncPiece = { id: string; savedAt: number; updatedAt?: number }
/** Fassung eines Stücks für den Abgleich: Ändern von Modell oder Handle zählt mit */
export const versionOf = (p: SyncPiece) => Math.max(p.savedAt, p.updatedAt ?? 0)

export type RemoteEntry<P> = { id: string; version: number; deletedAt?: number; piece: P | null }

/**
 * Stand des Servers in die eigene Liste einmischen. `deleted`: hier gelöschte Stücke, deren
 * Löschen noch nicht hochgeladen ist (die bringt der Server sonst zurück). `limit`: so viele
 * Stücke hält das Gerät, die neuesten zuerst. `changed` sagt, ob die Liste neu geschrieben werden muss.
 */
export function mergeLibrary<P extends SyncPiece>(
  local: P[],
  remote: RemoteEntry<P>[],
  deleted: Record<string, number>,
  limit: number,
): { pieces: P[]; changed: boolean } {
  const byId = new Map(local.map((p) => [p.id, p]))
  let touched = false
  for (const r of remote) {
    const mine = byId.get(r.id)
    if (r.deletedAt !== undefined) {
      if (mine && versionOf(mine) <= r.deletedAt) {
        byId.delete(r.id)
        touched = true
      }
      continue
    }
    if (!r.piece) continue
    if (mine ? r.version > versionOf(mine) : !(deleted[r.id] >= r.version)) {
      byId.set(r.id, r.piece)
      touched = true
    }
  }
  if (!touched) return { pieces: local, changed: false }
  const pieces = [...byId.values()].sort((a, b) => b.savedAt - a.savedAt).slice(0, limit)
  const same = pieces.length === local.length && pieces.every((p, i) => p === local[i])
  return { pieces: same ? local : pieces, changed: !same }
}

/** Was noch hochzuladen ist: Stücke, deren Fassung der Server von diesem Gerät noch nicht hat */
export function unsyncedPieces<P extends SyncPiece>(local: P[], pushed: Record<string, number>, skip: (p: P) => boolean): P[] {
  return local.filter((p) => !skip(p) && pushed[p.id] !== versionOf(p))
}
