import { useEffect } from 'react'
import { CircleHelp, X } from 'lucide-react'

/**
 * Player-facing guide to the house rules in RULES.md, shown in the same side
 * drawer the table uses. Keep it in sync with RULES.md when rules change.
 */
export function HowToPlayDrawer({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="drawer-scrim" onClick={onClose}>
      <aside className="rules-drawer how-to-play" role="dialog" aria-modal="true" aria-labelledby="how-to-play-title" onClick={(event) => event.stopPropagation()}>
        <button className="drawer-close" onClick={onClose} aria-label="Close how to play"><X size={20} /></button>
        <div className="eyebrow eyebrow--green">HOW TO PLAY</div>
        <h2 id="how-to-play-title">Lowest score wins.</h2>
        <p>Remember your cards, swap away the high ones, and call Cambio when you think you’re lowest. 2 to 6 players.</p>

        <section className="howto-section">
          <h3>1 · The deal</h3>
          <ul>
            <li>Everyone gets the same number of face-down cards in two rows. The host picks how many.</li>
            <li>No peeking: you start knowing none of your cards.</li>
            <li>One card is flipped to start the discard pile.</li>
          </ul>
        </section>

        <section className="howto-section">
          <h3>2 · Your turn</h3>
          <ul>
            <li><b>Draw from the deck.</b> Swap it with one of your cards (the old one goes face-up on the discard), or discard it straight away.</li>
            <li><b>Or take the top discard.</b> You must swap it in.</li>
            <li><b>Or call Cambio</b>, instead of drawing.</li>
          </ul>
        </section>

        <section className="howto-section">
          <h3>3 · Powers</h3>
          <p>A power works only when you draw a card from the deck and discard it straight away.</p>
          <div className="drawer-rule"><b>7 or 8</b><span>Peek at one of your own cards</span></div>
          <div className="drawer-rule"><b>9 or 10</b><span>Peek at another player’s card</span></div>
          <div className="drawer-rule"><b>J</b><span>Skip the next player (2 players: go again)</span></div>
          <div className="drawer-rule"><b>Q</b><span>Blind-swap two cards from two different players, yours included</span></div>
          <div className="drawer-rule"><b>Black K</b><span>Look at two cards from two different players, then swap them or not</span></div>
          <div className="drawer-rule"><b>Red K</b><span>No power, but worth −1</span></div>
        </section>

        <section className="howto-section">
          <h3>4 · Matching</h3>
          <ul>
            <li>Whenever a card lands on the discard pile, <b>anyone</b> can double-tap a face-down card they think has the same rank. Fastest tap wins.</li>
            <li><b>Your card, right:</b> it’s gone. Its spot stays empty.</li>
            <li><b>Someone else’s card, right:</b> it’s gone, and you give them one of your cards.</li>
            <li><b>Wrong:</b> everyone sees the card, it goes back, and you take a penalty card.</li>
            <li>Matching stays open until the next player draws.</li>
          </ul>
        </section>

        <section className="howto-section">
          <h3>5 · Calling Cambio</h3>
          <ul>
            <li>Call it at the start of your turn. Everyone else gets one final turn.</li>
            <li>Your cards are protected and you can’t match after calling.</li>
            <li>Run out of cards and you call Cambio automatically on your next turn.</li>
            <li>After the final turn, everyone gets a last chance to match, then taps Done to reveal scores.</li>
          </ul>
        </section>

        <section className="howto-section">
          <h3>6 · Scoring</h3>
          <div className="drawer-rule"><b>A</b><span>1 point</span></div>
          <div className="drawer-rule"><b>2–10</b><span>Face value</span></div>
          <div className="drawer-rule"><b>J · Q</b><span>11 · 12</span></div>
          <div className="drawer-rule"><b>K</b><span>Black 13 · red −1</span></div>
          <ul>
            <li>The caller wins only with the <b>lowest score outright</b>. If anyone ties them, those tied players win instead.</li>
            <li>If someone else is lower, whoever is lowest wins.</li>
          </ul>
        </section>

        <section className="howto-section">
          <h3>7 · Series</h3>
          <ul>
            <li>Rooms play best-of-X. First to win more than half (2 of 3, 3 of 5) takes the series.</li>
            <li>If two players reach it together, the next outright win between them decides it.</li>
            <li>At the finish line the host can propose a longer series. It continues only if everyone votes yes.</li>
          </ul>
        </section>

        <div className="drawer-note"><CircleHelp size={18} /> Results and head-to-head records are saved by player name. Use the same name each time to keep your record.</div>
      </aside>
    </div>
  )
}
