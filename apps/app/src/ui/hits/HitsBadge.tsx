import { Link } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { t } from '@piano/core/i18n'
import { monthKey } from '@piano/core/music/hits'
import { api } from '../../../../../convex/_generated/api'
import { hitsAvailable } from './hitsApi'
import '../../styles/hits.css'

function Badge() {
  const top = useQuery(api.hits.top, { month: monthKey() })
  return (
    <Link to="/piano/hits" className="hits-badge" aria-label={t.hits.badgeLabel(top?.title)}>
      <span className="hits-badge-dot" aria-hidden="true" />
      {t.hits.badge}
      {top && <span className="hits-badge-top">#1 {top.title}</span>}
    </Link>
  )
}

/** Oben rechts auf /app/piano: „Hits“ und der aktuelle Erste, live. Ohne Convex nichts. */
export function HitsBadge() {
  return hitsAvailable() ? <Badge /> : null
}
