/**
 * Argumente für `hits:seedEntry`: die eingebauten Stücke als Link-Code, mit Modell und Handle.
 *   pnpm --filter @piano/app exec tsx scripts/seedArgs.ts [handle]
 * Gibt je Stück eine Zeile JSON aus, z. B. für `npx convex run hits:seedEntry '<json>' --prod`.
 */
import { encodePieceRaw } from '@piano/core/music/pianoShare'
import { builtInPiece } from '../src/ui/piano/pieces'

const handle = process.argv[2]
for (const id of ['leuchtreklame', 'ereignishorizont']) {
  const piece = builtInPiece(id)
  if (!piece) throw new Error(`kein eingebautes Stück ${id}`)
  console.log(JSON.stringify({ code: encodePieceRaw(piece), model: 'Claude', ...(handle ? { handle } : {}) }))
}
