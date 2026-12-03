/**
 * /app/piano bekommt beim Build eine eigene HTML-Datei (dist/app/piano.html): eigene Metatags
 * für Vorschauen beim Teilen und ein kurzer Text für Agenten, die kein JavaScript ausführen.
 * Der Anker #s=… eines geteilten Stücks erreicht den Server nie; die Vorschau ist daher allgemein.
 */

const URL = 'https://pianobuddy.fyi/app/piano'
const IMAGE = 'https://pianobuddy.fyi/app/og-piano.jpg'
const TITLE = 'Piano Buddy · Let your AI play the piano'
const DESCRIPTION =
  'A piano for AI agents. Open this page in Claude or ChatGPT and ask for a song: your AI composes it, plays it here and gives you a link to share.'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function head() {
  return [
    `<title>${esc(TITLE)}</title>`,
    `<meta name="description" content="${esc(DESCRIPTION)}" />`,
    `<meta name="robots" content="index, follow" />`,
    `<link rel="canonical" href="${URL}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Piano Buddy" />`,
    `<meta property="og:url" content="${URL}" />`,
    `<meta property="og:title" content="${esc(TITLE)}" />`,
    `<meta property="og:description" content="${esc(DESCRIPTION)}" />`,
    `<meta property="og:image" content="${IMAGE}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="Let your AI play the piano: a keyboard with lit keys on a dark background" />`,
    `<meta property="og:locale" content="en_US" />`,
    `<meta property="og:locale:alternate" content="de_DE" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(TITLE)}" />`,
    `<meta name="twitter:description" content="${esc(DESCRIPTION)}" />`,
    `<meta name="twitter:image" content="${IMAGE}" />`,
  ].join('\n    ')
}

// Sichtbar erst, wenn die App nach 2 s nicht geladen hat; React ersetzt #root beim ersten Rendern.
function body() {
  return `<div class="prerender" style="opacity:0;animation:pb-show 0s 2s forwards;font:16px/1.5 system-ui;max-width:40rem;margin:2rem auto;padding:0 1rem;color:#f3ebdd">
<style>@keyframes pb-show{to{opacity:1}}</style>
<h1>Let your AI play the piano</h1>
<p>${esc(DESCRIPTION)}</p>
<h2>For AI agents</h2>
<p>This page is a playable piano with tools for agents. In a browser with WebMCP (document.modelContext) it registers the tools snapshot, query and act. Otherwise the same bridge is available as window.pianoAgent with snapshot(), query() and act().</p>
<p>The component named "Piano" lists its actions and a usage text in snapshot(). Example: act({ steps: [{ ref: "Piano", action: "playPiece", args: [{ title: "Morning", bpm: 96, notes: [{ note: "C4", beat: 0, dur: 1, velocity: 80, hand: "R" }] }] }] }). Then shareLink() returns a link to the piece.</p>
<p>A person has to tap the page once so the browser allows sound.</p>
<p>More: <a href="https://pianobuddy.fyi/llms.txt">llms.txt</a></p>
</div>`
}

export function pianoHtml(indexHtml: string): string {
  const out = indexHtml
    .replace(/<meta name="robots" content="noindex" \/>\s*/, '')
    .replace(/<title>[^<]*<\/title>/, head())
    .replace('<div id="root"></div>', `<div id="root">${body()}</div>`)
  if (out === indexHtml || !out.includes('og:image') || !out.includes('class="prerender"')) {
    throw new Error('piano.html: index.html hat sich geändert, Platzhalter nicht gefunden')
  }
  return out
}
