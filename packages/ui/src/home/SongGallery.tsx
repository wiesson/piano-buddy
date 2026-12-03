import { LESSONS, stagesFor, type Lesson } from '@piano/core/music/lessons'
import { CLEAN_GOAL } from '@piano/core/practice/goal'
import { recommendedVersion } from '@piano/core/practice/progress'
import { store } from '@piano/core/sync/store'
import { localized, t } from '@piano/core/i18n'
import { illustration } from '../illustrations'

/** Lieder mit Illustration als Karten, optional mit Stand der Stufen */
export function SongGallery({ onOpen, showProgress = true }: { onOpen: (l: Lesson) => void; showProgress?: boolean }) {
  return (
    <ul className="pb-gallery">
      {LESSONS.filter((l) => l.illustration).map((l) => {
        const target = showProgress ? recommendedVersion(l.id) : l
        const stages = showProgress ? stagesFor(target) : []
        const done = showProgress ? stages.filter((s) => store.cleanCount(target.id, s) >= CLEAN_GOAL).length : 0
        const subtitle = showProgress ? t.home.songMeta(done, stages.length) : (t.home.songSubtitles[l.id] ?? '')
        return (
          <li key={l.id}>
            <button type="button" className="pb-song" onClick={() => onOpen(target)}>
              <img src={illustration(l.illustration)} alt="" loading="lazy" />
              <span className="pb-song-body">
                <span className="pb-song-title">{localized(l.title)}</span>
                {subtitle && <span className="pb-mono">{subtitle}</span>}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
