import { Capacitor } from '@capacitor/core'

/**
 * Läuft die App in einem normalen Browser-Tab? Nur dort ist die Website (pianobuddy.fyi) der
 * Startpunkt, zu dem man zurück will. In der iOS-App und als installierte PWA (eigenes Fenster,
 * display-mode standalone/fullscreen/minimal-ui) gibt es keine Website, nur die App.
 */
export function inBrowserTab(): boolean {
  if (Capacitor.isNativePlatform()) return false
  // iOS Safari meldet „Zum Home-Bildschirm“ zusätzlich über navigator.standalone
  if ((navigator as Navigator & { standalone?: boolean }).standalone) return false
  return !window.matchMedia(
    '(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui), (display-mode: window-controls-overlay)',
  ).matches
}

/** Kam dieser Seitenaufruf von der Website (gleiche Domain, außerhalb von /app)? */
export function cameFromSite(): boolean {
  try {
    const ref = new URL(document.referrer)
    return ref.origin === window.location.origin && !ref.pathname.startsWith('/app')
  } catch {
    return false
  }
}
