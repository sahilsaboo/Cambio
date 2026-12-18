import { useEffect } from 'react'

const ALERT_TITLE = 'Your turn · Cambio'
const BLINK_MS = 1000

/**
 * While `active` and the tab is hidden, alternates the tab title with a
 * "Your turn" alert so a player in another tab notices the table is waiting.
 * Restores the original title once the tab is visible or the alert ends.
 * Touches only document.title (no React state), so nothing re-renders.
 */
export function useTurnAlert(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const original = document.title
    let timer: number | undefined

    const stop = () => {
      window.clearInterval(timer)
      timer = undefined
      document.title = original
    }
    const start = () => {
      if (timer !== undefined) return
      document.title = ALERT_TITLE
      timer = window.setInterval(() => {
        document.title = document.title === ALERT_TITLE ? original : ALERT_TITLE
      }, BLINK_MS)
    }
    const sync = () => (document.visibilityState === 'hidden' ? start() : stop())

    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      stop()
    }
  }, [active])
}
