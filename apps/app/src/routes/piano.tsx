import { createFileRoute } from '@tanstack/react-router'
import { PianoPage } from '../ui/piano/PianoPage'

/** Freies WebMCP-Piano ohne Übe-Ablauf (unter /app/piano) */
export const Route = createFileRoute('/piano')({ component: PianoPage })
