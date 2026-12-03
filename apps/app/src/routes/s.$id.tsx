import { createFileRoute } from '@tanstack/react-router'
import { ShortPiece } from '../ui/hits/ShortPiece'

/** Kurzlink eines geteilten Stücks (/app/s/k7f3qa): öffnet es im Klavier wie ein langer Link */
export const Route = createFileRoute('/s/$id')({ component: Short })

function Short() {
  const { synced } = Route.useRouteContext()
  const { id } = Route.useParams()
  return <ShortPiece id={id} synced={synced} />
}
