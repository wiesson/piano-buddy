import { createFileRoute } from '@tanstack/react-router'
import { MONTH_KEY } from '@piano/core/music/hits'
import { t } from '@piano/core/i18n'
import { HitsPage } from '../ui/hits/HitsPage'

/** Song des Monats: Rangliste, nach Modell, Archiv (?m=2026-11) */
export const Route = createFileRoute('/piano_/hits')({
  validateSearch: (search: Record<string, unknown>): { m?: string } =>
    typeof search.m === 'string' && MONTH_KEY.test(search.m) ? { m: search.m } : {},
  component: Hits,
})

function Hits() {
  const { synced } = Route.useRouteContext()
  const { m } = Route.useSearch()
  if (!synced) return <p className="hits-offline">{t.hits.unavailable}</p>
  return <HitsPage key={m ?? 'now'} month={m} />
}
