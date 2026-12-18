import { useEffect, useRef, useState } from 'react'
import { Check, Sparkles } from 'lucide-react'
import { AUTO_START_DELAY_MS, type RoomSnapshot } from '../../shared/protocol'
import { Avatar } from '../ui/common'
import { personFor } from '../ui/person'

/**
 * Pop-up for the server's auto-deal countdown. Lobby keys it by the deal time,
 * so a restarted countdown remounts. "Not ready" (or Escape) un-readies this
 * player, which makes the server drop the countdown for everyone.
 */
export function DealCountdownDialog({
  snapshot,
  playerId,
  onCancel,
}: {
  snapshot: RoomSnapshot
  playerId: string
  onCancel: () => Promise<void>
}) {
  const seconds = useSecondsUntil(snapshot.autoStartAt ?? 0)
  const [cancelling, setCancelling] = useState(false)
  const cancelButton = useRef<HTMLButtonElement>(null)

  const cancel = () => {
    if (cancelling) return
    setCancelling(true)
    // On success the countdown ends and this unmounts; on failure, allow another try.
    onCancel().finally(() => setCancelling(false))
  }

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    cancelButton.current?.focus()
    return () => previous?.focus()
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') cancel()
      // The cancel button is the dialog's only control, so Tab stays on it.
      if (event.key === 'Tab') {
        event.preventDefault()
        cancelButton.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const players = snapshot.players
  return (
    <div className="dialog-backdrop deal-backdrop">
      <section className="dialog deal-dialog" role="dialog" aria-modal="true" aria-labelledby="deal-dialog-title" aria-describedby="deal-dialog-number">
        <div className="eyebrow eyebrow--green"><Sparkles size={14} /> Everyone’s ready</div>
        <div id="deal-dialog-number" className="deal-number" aria-live="assertive" aria-atomic="true">
          {seconds > 0
            ? <span key={seconds} aria-label={`Dealing in ${seconds}`}>{seconds}</span>
            : <span aria-label="Dealing now"><Sparkles size={44} /></span>}
        </div>
        <h2 id="deal-dialog-title">Dealing game {snapshot.gameNumber + 1}…</h2>
        <p>{players.length} players at the table. Tap Not ready to hold the deal.</p>
        <ul className="deal-players">
          {players.map((player, index) => (
            <li key={player.id}>
              <Avatar person={personFor(player, index)} small />
              <span>{player.id === playerId ? 'You' : player.name}</span>
              <Check size={14} aria-label="Ready" />
            </li>
          ))}
        </ul>
        <button ref={cancelButton} className="button button--ghost deal-cancel" onClick={cancel} disabled={cancelling}>
          Not ready
        </button>
      </section>
    </div>
  )
}

/**
 * Whole seconds left until `at`, ticking. Capped at the full delay in case
 * this device's clock runs behind the server's.
 */
function useSecondsUntil(at: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 200)
    return () => window.clearInterval(timer)
  }, [])
  return Math.min(AUTO_START_DELAY_MS / 1000, Math.ceil((at - now) / 1000))
}
