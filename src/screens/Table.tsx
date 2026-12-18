import { useState, type CSSProperties } from 'react'
import { Check, CircleHelp, Trophy, WifiOff, X } from 'lucide-react'
import type { Card } from '../../shared/engine/cards'
import type { CardRef, PlayerId } from '../../shared/engine/types'
import type { GameView, PlayerView, SlotView } from '../../shared/engine/view'
import type { HostDecision, PlayerAction, RoomSnapshot, SeriesView } from '../../shared/protocol'
import type { CommandInput } from '../net/useRoom'
import { useTurnAlert } from '../net/useTurnAlert'
import { Avatar, Logo } from '../ui/common'
import { personFor } from '../ui/person'
import { PlayingCard } from '../ui/PlayingCard'
import { boardLayout, cardName, opponentsInOrder, orientationFor, promptFor, revealKey, seatPositions, type Reveal, type SeatPosition } from './tableText'
import { markText, type Glow, type PowerMark, type SwapTag } from './usePowerMarks'

type Selection = { key: string; refs: CardRef[] }

/** A match needs two taps on the same card within this window, to avoid accidental penalties. */
const MATCH_ARM_MS = 2000

export function Table({
  snapshot,
  playerId,
  reveals,
  powerMarks,
  swapTags,
  powerGlows,
  message,
  activity,
  connectionProblem,
  run,
  onLeave,
  onDismissResult,
  onReadyForNext,
}: {
  snapshot: RoomSnapshot
  playerId: PlayerId
  /** Cards briefly face-up for this player: private peeks and public match attempts. */
  reveals: Record<string, Reveal>
  /** Lasting notes on positions another player's power touched (shown on your own board). */
  powerMarks: Record<string, PowerMark>
  /** Positions a player just swapped a drawn card into (shown on other players' boards). */
  swapTags: Record<string, SwapTag>
  /** Positions a power or a swap just touched; they glow briefly. */
  powerGlows: Record<string, Glow>
  /** Latest table event or error, shown in place of the prompt for a few seconds. */
  message: string | null
  /** Most recent table events, oldest first. */
  activity: string[]
  connectionProblem: string | null
  run: (command: CommandInput) => void
  onLeave: () => void
  onDismissResult: () => void
  /** Readies up for the next game and returns to the room. */
  onReadyForNext: () => void
}) {
  const view = snapshot.game as GameView
  const [rulesOpen, setRulesOpen] = useState(false)
  const [armed, setArmed] = useState<{ key: string; windowId: number } | null>(null)
  const [rawSelection, setSelection] = useState<Selection>({ key: '', refs: [] })

  const indexOf = (id: PlayerId) => Math.max(0, snapshot.players.findIndex((player) => player.id === id))
  const nameOf = (id: PlayerId) => snapshot.names[id] ?? 'Someone'
  const personOf = (id: PlayerId) => personFor({ name: nameOf(id) }, indexOf(id))
  const connected = (id: PlayerId) => snapshot.players.find((player) => player.id === id)?.connected ?? false
  const act = (action: PlayerAction) => run({ type: 'game.action', action })
  const decide = (decision: HostDecision, target: PlayerId) => run({ type: 'host.decide', decision, playerId: target })

  const me = view.players.find((player) => player.id === playerId)
  const seated = Boolean(me)
  const myTurn = view.currentPlayerId === playerId
  const power = view.power && view.power.playerId === playerId ? view.power : null
  const owesGive = view.pendingGives.find((give) => give.giverId === playerId)
  const mustPlace = (me?.pendingCardCount ?? 0) > 0
  const anyPending = view.pendingGives.length > 0 || view.players.some((player) => player.pendingCardCount > 0)
  const frozen = view.callerId === playerId && view.phase !== 'playing'
  const canMatch = Boolean(view.matchingWindow) && seated && !frozen && !me?.done && !owesGive && !mustPlace && view.phase !== 'ended'
  const isProtected = (id: PlayerId) => view.players.find((player) => player.id === id)?.protected ?? false
  // Owed and unplaced cards block the whole table, so they alert like a turn.
  useTurnAlert(seated && view.phase !== 'ended' && (myTurn || Boolean(owesGive) || mustPlace))

  // A queen / black-king selection only applies to the power that is active right now.
  const selectionKey = power ? `${view.gameId}:${view.turnNumber}:${power.type}` : ''
  const selection = rawSelection.key === selectionKey ? rawSelection.refs : []
  const isSelected = (ref: CardRef) =>
    selection.some((entry) => entry.playerId === ref.playerId && entry.slotId === ref.slotId) ||
    Boolean(power?.selection?.some((entry) => entry.playerId === ref.playerId && entry.slotId === ref.slotId))

  const toggleSelection = (ref: CardRef) => {
    const without = selection.filter((entry) => entry.playerId !== ref.playerId)
    const alreadyChosen = selection.some((entry) => entry.playerId === ref.playerId && entry.slotId === ref.slotId)
    const next = alreadyChosen ? without : [...without, ref].slice(-2)
    setSelection({ key: selectionKey, refs: next })
  }

  /** Face-up card for a position this player may see right now, if any. */
  const faceAt = (owner: PlayerId, slot: SlotView): Card | null => {
    if (!slot.hasCard) return null
    if (view.result) {
      const filled = view.players.find((player) => player.id === owner)?.slots.filter((candidate) => candidate.hasCard) ?? []
      const index = filled.findIndex((candidate) => candidate.id === slot.id)
      return view.result.hands[owner]?.[index] ?? null
    }
    const kingCard = power?.revealed?.find((entry) => entry.playerId === owner && entry.slotId === slot.id)
    if (kingCard) return kingCard.card
    return reveals[revealKey({ playerId: owner, slotId: slot.id })]?.card ?? null
  }

  /** What tapping a face-down card does right now, or undefined if nothing. */
  const cardAction = (owner: PlayerId, slot: SlotView): (() => void) | undefined => {
    if (!slot.hasCard || !seated || view.phase === 'ended') return undefined
    const ref = { playerId: owner, slotId: slot.id }
    const mine = owner === playerId
    if (owesGive) return mine ? () => act({ type: 'give-card', slotId: slot.id }) : undefined
    if (mustPlace) return undefined
    if (myTurn && view.turnStage === 'holding') return mine ? () => act({ type: 'swap-held', slotId: slot.id }) : undefined
    if (power) {
      if (power.type === 'own-peek') return mine ? () => act({ type: 'peek-own', slotId: slot.id }) : undefined
      if (isProtected(owner)) return undefined
      if (power.type === 'opponent-peek') return mine ? undefined : () => act({ type: 'peek-opponent', target: ref })
      if (power.selection) return undefined
      return () => toggleSelection(ref)
    }
    if (canMatch && view.matchingWindow && !isProtected(owner)) {
      const windowId = view.matchingWindow.id
      const key = revealKey(ref)
      return () => {
        if (armed?.key === key && armed.windowId === windowId) {
          setArmed(null)
          act({ type: 'match', windowId, target: ref })
          return
        }
        const next = { key, windowId }
        setArmed(next)
        window.setTimeout(() => setArmed((current) => (current === next ? null : current)), MATCH_ARM_MS)
      }
    }
    return undefined
  }

  // An armed card only counts while its matching window is still the open one.
  const armedKey = armed && armed.windowId === view.matchingWindow?.id ? armed.key : null
  const isArmed = (ref: CardRef) => armedKey === revealKey(ref)

  // Powers can run out of legal targets, e.g. a 9 when the only opponent is the protected caller.
  const powerHasTargets = !power || power.type === 'own-peek' || Boolean(power.selection) || (() => {
    const eligible = view.players.filter((player) => !player.protected && player.slots.some((slot) => slot.hasCard))
    if (power.type === 'opponent-peek') return eligible.some((player) => player.id !== playerId)
    return eligible.length >= 2
  })()

  const opponents = opponentsInOrder(view.seatOrder, playerId)
  const positions = seatPositions(opponents.length)
  const highlighted = Boolean(owesGive || (myTurn && view.turnStage === 'holding') || power?.type === 'own-peek')

  const myColumns = Math.max(1, ...(me?.slots.map((slot) => slot.column + 1) ?? [1]))
  const visibleDiscards = view.discardPile.slice(-3)
  const previousDiscard = view.discardPile.at(-2)
  const top = view.discardPile.at(-1)
  const canStartTurn = myTurn && view.turnStage === 'awaiting-draw' && !anyPending
  const cambioEnabled = canStartTurn && view.phase === 'playing'
  const held = view.held
  const offline = view.seatOrder.filter((id) => id !== playerId && !connected(id))
  const isHost = snapshot.hostPlayerId === playerId
  const score = seriesScore(snapshot.series, playerId, nameOf)

  return (
    <main className="game-shell">
      <nav className="game-nav">
        <Logo />
        <div className="turn-status">
          <span className="pulse-dot" />
          <b>Game {snapshot.gameNumber}</b>
          <small>{snapshot.series ? `Best of ${snapshot.series.bestOf} · ` : ''}{view.phase === 'final-turns' ? `Final turns · ${view.finalTurnsRemaining.length} left` : view.phase === 'done-window' ? 'Last matches' : view.phase === 'ended' ? 'Game over' : `Turn ${view.turnNumber}`}</small>
          {score && (
            <small className="series-score" aria-label={`Series score: ${score.full}`}>
              <span className="series-score-full">{score.full}</span>
              <span className="series-score-short">{score.short}</span>
            </small>
          )}
        </div>
        <div className="game-nav-actions">
          <button onClick={() => setRulesOpen(true)}><CircleHelp size={18} /> Rules</button>
          <span className="round-avatar" style={{ background: personOf(playerId).color }}>{personOf(playerId).initial}</span>
        </div>
      </nav>

      {/* The opponent count lets phone CSS shrink seats only when 5–6 players crowd the top row. */}
      <section className={`game-table game-table--opponents-${opponents.length}`}>
        {opponents.map((id, index) => {
          const player = view.players.find((candidate) => candidate.id === id)
          if (!player) return null
          return (
            <Seat
              key={id}
              position={positions[index] ?? 'top'}
              player={player}
              name={nameOf(id)}
              person={personOf(id)}
              view={view}
              online={connected(id)}
              isSelected={(ref) => isSelected(ref) || isArmed(ref)}
              glowAt={(ref) => powerGlows[revealKey(ref)]?.kind ?? null}
              isSwapTagged={(ref) => revealKey(ref) in swapTags}
              faceAt={faceAt}
              cardAction={cardAction}
            />
          )
        })}

        <div className="table-center">
          <div className="pile-wrap">
            <span>DRAW PILE</span>
            <div className="deck-stack">
              <span /><span />
              <PlayingCard hidden onClick={canStartTurn ? () => act({ type: 'draw-deck' }) : undefined} label="Draw from deck" />
              <b>{view.drawPileCount}</b>
            </div>
          </div>
          <div className="pile-wrap discard-pile-wrap">
            <span>DISCARD</span>
            <div className={`discard-stack ${visibleDiscards.length === 0 ? 'discard-stack--empty' : ''}`} role="group" aria-label={top ? `Discard pile. Top card ${cardName(top)}` : 'Discard pile is empty'}>
              {visibleDiscards.map((card, index) => {
                const isTop = index === visibleDiscards.length - 1
                const distanceFromTop = visibleDiscards.length - 1 - index
                const position = [
                  { x: 0, y: 0, rotation: -1.5 },
                  { x: -20, y: -3, rotation: -4 },
                  { x: 5, y: 5, rotation: 4.5 },
                ][distanceFromTop]
                return (
                  <span
                    className={`discard-layer ${isTop ? 'discard-layer--top' : ''} ${distanceFromTop === 1 ? 'discard-layer--previous' : ''}`}
                    key={card.id}
                    style={{ '--discard-x': `${position.x}px`, '--discard-y': `${position.y}px`, '--discard-rotation': `${position.rotation}deg`, '--discard-layer': index } as CSSProperties}
                  >
                    <PlayingCard card={card} label={isTop ? `Top discard, ${cardName(card)}` : `Earlier discard, ${cardName(card)}`} />
                  </span>
                )
              })}
              {visibleDiscards.length === 0 && <span className="discard-empty-copy">Empty</span>}
            </div>
            <small className="previous-discard" aria-live="polite">
              {previousDiscard ? <>Previous <b>{cardName(previousDiscard)}</b></> : 'No previous card yet'}
            </small>
          </div>
          {held && (
            <div className="drawn-card">
              <span>{held.playerId === playerId ? 'YOUR DRAW' : `${nameOf(held.playerId).toUpperCase()}’S DRAW`}</span>
              <PlayingCard
                card={held.card ?? undefined}
                hidden={!held.card}
                onClick={held.playerId === playerId ? () => act({ type: 'discard-held' }) : undefined}
                label={held.playerId === playerId ? 'Discard drawn card' : 'Card being decided'}
              />
              <small>{held.playerId !== playerId ? 'Deciding…' : 'Tap to discard'}</small>
            </div>
          )}
        </div>

        {view.matchingWindow && view.phase !== 'ended' && (
          <div className="match-window-badge">
            <span className="pulse-dot" />
            <b>Match open: {view.matchingWindow.rank}s</b>
            <small>{view.phase === 'done-window' ? 'Closes when everyone taps Done' : 'Closes on the next draw'}</small>
          </div>
        )}

        {isHost && offline.length > 0 && view.phase !== 'ended' && (
          <HostPanel view={view} offline={offline} nameOf={nameOf} skipping={(id) => snapshot.players.find((player) => player.id === id)?.skipWhileAway ?? false} decide={decide} />
        )}

        {activity.length > 0 && view.phase !== 'ended' && (
          <ol className="activity-log" aria-label="Recent activity">
            {activity.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
          </ol>
        )}

        {connectionProblem && <div className="connection-banner table-connection"><WifiOff size={15} /> {connectionProblem}</div>}

        {/* Bottom dock: prompts and trays stack above your hand instead of covering it. */}
        <div className="table-dock">

        {power && (
          <PowerTray
            power={power}
            hasTargets={powerHasTargets}
            selection={selection}
            onSkip={() => act({ type: 'skip-power' })}
            onQueen={() => act({ type: 'queen-swap', first: selection[0], second: selection[1] })}
            onLook={() => act({ type: 'king-look', first: selection[0], second: selection[1] })}
            onDecide={(swap) => act({ type: 'king-decide', swap })}
          />
        )}

        {!power && owesGive && (
          <div className="match-tray">
            <div><b>Give a card to {nameOf(owesGive.recipientId)}</b><span>Tap one of your face-down cards. It goes to them unseen. The next turn waits for this.</span></div>
          </div>
        )}

        {!power && !owesGive && mustPlace && (
          <div className="match-tray">
            <div><b>Place your received card</b><span>Tap an empty position, or add a new position at the end of a row. The next turn waits for this.</span></div>
            <button onClick={() => act({ type: 'place-card', placement: { newInRow: 0 } })}>New top position</button>
            <button onClick={() => act({ type: 'place-card', placement: { newInRow: 1 } })}>New bottom position</button>
          </div>
        )}

        {!power && !owesGive && !mustPlace && view.phase === 'done-window' && me && view.callerId !== playerId && (
          <div className="final-turn-tray">
            <div>
              <b>{me.done ? 'Waiting for the others' : 'Final matches'}</b>
              <span>{me.done ? `Still matching: ${waitingNames(view, nameOf)}` : 'Match any last cards, then tap Done. Scores are revealed once everyone is done.'}</span>
            </div>
            {!me.done && <button onClick={() => act({ type: 'mark-done' })}>Done</button>}
          </div>
        )}
        <div className="game-toast"><span>{String(view.turnNumber).padStart(2, '0')}</span>{armedKey ? 'Tap the same card again to match' : message ?? promptFor(view, playerId, nameOf)}</div>
        {me && (
          <div className={`your-area ${myTurn && view.phase !== 'ended' ? 'your-area--active' : ''}`}>
            <div className="your-label">
              <Avatar person={personOf(playerId)} small />
              <span>
                <b>Your cards</b>
                <small>{me.cardCount} cards{me.pendingCardCount ? ` · ${me.pendingCardCount} to place` : ''}{me.protected ? ' · protected' : ''}</small>
              </span>
            </div>
            <div className="your-hand card-board" style={{ '--card-columns': myColumns } as CSSProperties}>
              {me.slots.map((slot) => {
                const ref = { playerId, slotId: slot.id }
                const face = faceAt(playerId, slot)
                const onClick = cardAction(playerId, slot)
                return (
                  <span
                    className={`card-slot ${slot.hasCard ? '' : 'card-slot--empty'} ${powerGlows[revealKey(ref)]?.kind === 'power' ? 'card-slot--targeted' : ''}`}
                    key={slot.id}
                    style={{ gridColumn: slot.column + 1, gridRow: slot.row + 1 }}
                  >
                    {slot.hasCard && powerMarks[revealKey(ref)] && (
                      <span className="card-mark">{markText(powerMarks[revealKey(ref)], nameOf)}</span>
                    )}
                    {slot.hasCard && (
                      <PlayingCard
                        hidden={!face}
                        card={face ?? undefined}
                        mini
                        selected={isSelected(ref) || isArmed(ref) || (highlighted && Boolean(onClick))}
                        onClick={onClick}
                        label={`Your card in row ${slot.row + 1}, column ${slot.column + 1}`}
                      />
                    )}
                    {!slot.hasCard && mustPlace && !owesGive && (
                      <button className="empty-slot-target" onClick={() => act({ type: 'place-card', placement: { slotId: slot.id } })} aria-label={`Place card in empty row ${slot.row + 1}, column ${slot.column + 1}`}><span>+</span></button>
                    )}
                  </span>
                )
              })}
            </div>
            <button className={`cambio-button ${view.callerId ? 'called' : ''}`} onClick={() => act({ type: 'call-cambio' })} disabled={!cambioEnabled}>
              {view.callerId ? <><Check size={18} /> {view.callerId === playerId ? 'Cambio called' : `${nameOf(view.callerId)} called`}</> : <>Call Cambio</>}
            </button>
          </div>
        )}

        </div>
      </section>

      {view.phase === 'ended' && view.result && (
        <ResultDialog view={view} series={snapshot.series} playerId={playerId} isHost={isHost} nameOf={nameOf} onClose={onDismissResult} onReady={onReadyForNext} />
      )}

      {rulesOpen && (
        <div className="drawer-scrim" onClick={() => setRulesOpen(false)}>
          <aside className="rules-drawer" onClick={(event) => event.stopPropagation()}>
            <button className="drawer-close" onClick={() => setRulesOpen(false)} aria-label="Close rules"><X size={20} /></button>
            <div className="eyebrow eyebrow--green">HOUSE RULES</div>
            <h2>{nameOf(snapshot.hostPlayerId)}’s rules</h2>
            <p>{view.players.length} players · {snapshot.settings.handSize} starting cards · {snapshot.settings.deckCount} deck{snapshot.settings.deckCount > 1 ? 's' : ''} · no pre-game peek.</p>
            <div className="drawer-rule"><b>7 or 8</b><span>Look at one of your own cards</span></div>
            <div className="drawer-rule"><b>9 or 10</b><span>Look at another player’s card</span></div>
            <div className="drawer-rule"><b>J</b><span>Skip the next player’s turn</span></div>
            <div className="drawer-rule"><b>Q</b><span>Blind-swap one card each from two players</span></div>
            <div className="drawer-rule"><b>Black K</b><span>Privately view one card each from two players, then swap or leave them</span></div>
            <div className="drawer-rule"><b>Red K</b><span>No power · worth −1 point</span></div>
            <div className="drawer-note"><CircleHelp size={18} /> Powers only activate when the drawn card itself is immediately discarded. A wrong match gives you a penalty card.</div>
            <button className="button button--green" onClick={onLeave}>Leave table</button>
          </aside>
        </div>
      )}
    </main>
  )
}

/**
 * Series wins for the nav once a game of the series is done, highest first.
 * Wide screens list everyone; phones show you and your closest rival.
 */
function seriesScore(series: SeriesView | null, playerId: PlayerId, nameOf: (id: PlayerId) => string): { full: string; short: string } | null {
  if (!series || series.gamesPlayed === 0) return null
  const ranked = [...series.standings].sort((a, b) => b.wins - a.wins)
  const label = (standing: SeriesView['standings'][number]) => `${standing.playerId === playerId ? 'You' : nameOf(standing.playerId)} ${standing.wins}`
  const mine = ranked.find((standing) => standing.playerId === playerId)
  const rival = ranked.find((standing) => standing.playerId !== playerId)
  const pair = [mine, rival].filter((standing) => standing !== undefined).sort((a, b) => b.wins - a.wins)
  return { full: ranked.map(label).join(' · '), short: pair.map(label).join(' · ') }
}

function waitingNames(view: GameView, nameOf: (id: PlayerId) => string): string {
  const waiting = view.players.filter((player) => !player.done && player.id !== view.callerId).map((player) => nameOf(player.id))
  return waiting.length ? waiting.join(', ') : 'nobody'
}

function Seat({
  position,
  player,
  name,
  person,
  view,
  online,
  isSelected,
  glowAt,
  isSwapTagged,
  faceAt,
  cardAction,
}: {
  position: SeatPosition
  player: PlayerView
  name: string
  person: ReturnType<typeof personFor>
  view: GameView
  online: boolean
  isSelected: (ref: CardRef) => boolean
  glowAt: (ref: CardRef) => Glow['kind'] | null
  isSwapTagged: (ref: CardRef) => boolean
  faceAt: (owner: PlayerId, slot: SlotView) => Card | null
  cardAction: (owner: PlayerId, slot: SlotView) => (() => void) | undefined
}) {
  // Turned to match where this player sits, so each card keeps one spot on the shared table.
  const layout = boardLayout(orientationFor(position), Math.max(1, ...player.slots.map((slot) => slot.column + 1)))
  const active = view.currentPlayerId === player.id
  const status = [
    `${player.cardCount} cards`,
    player.pendingCardCount ? `${player.pendingCardCount} to place` : null,
    !online ? 'offline' : null,
    player.protected ? 'protected' : null,
    view.phase === 'done-window' && player.done && !player.protected ? 'done' : null,
    active ? (view.phase === 'final-turns' ? 'final turn' : 'their turn') : null,
  ].filter(Boolean).join(' · ')

  return (
    <div className={`opponent opponent--${position} ${!online ? 'opponent--skipped' : ''} ${active ? 'opponent--active' : ''}`}>
      <div className="opponent-info"><Avatar person={person} small /><span><b>{name}</b><small>{status}</small></span></div>
      <div className="opponent-hand card-board" style={{ '--card-columns': layout.columns, '--card-rows': layout.rows } as CSSProperties}>
        {player.slots.map((slot) => {
          const ref = { playerId: player.id, slotId: slot.id }
          const face = faceAt(player.id, slot)
          const glow = glowAt(ref)
          return (
            <span
              className={`card-slot ${slot.hasCard ? '' : 'card-slot--empty'} ${glow === 'power' ? 'card-slot--targeted' : glow === 'swap' ? 'card-slot--swapped-in' : ''}`}
              key={slot.id}
              style={layout.cell(slot)}
            >
              {slot.hasCard && isSwapTagged(ref) && <span className="card-mark card-mark--new">New</span>}
              {slot.hasCard && (
                <PlayingCard
                  card={face ?? undefined}
                  hidden={!face}
                  mini
                  selected={isSelected(ref)}
                  onClick={cardAction(player.id, slot)}
                  label={`${name}’s card in row ${slot.row + 1}, column ${slot.column + 1}`}
                />
              )}
            </span>
          )
        })}
      </div>
    </div>
  )
}

function PowerTray({
  power,
  hasTargets,
  selection,
  onSkip,
  onQueen,
  onLook,
  onDecide,
}: {
  power: NonNullable<GameView['power']>
  hasTargets: boolean
  selection: CardRef[]
  onSkip: () => void
  onQueen: () => void
  onLook: () => void
  onDecide: (swap: boolean) => void
}) {
  const titles = {
    'own-peek': '7 / 8 · Peek at your card',
    'opponent-peek': '9 / 10 · Peek at another player',
    queen: 'Queen · Blind swap',
    'black-king': 'Black King · Look & swap',
  }
  const looked = power.type === 'black-king' && power.selection
  const help = !hasTargets
    ? 'No eligible cards right now (the Cambio caller’s cards are protected). Skip the power.'
    : power.type === 'own-peek'
    ? 'Tap one of your cards. Only you will see it.'
    : power.type === 'opponent-peek'
      ? 'Tap another player’s card. Only you will see it.'
      : looked
        ? 'Only you can see these two cards. Swap them or leave them.'
        : `${selection.length}/2 cards selected · one card each from two different players`
  return (
    <div className="power-tray">
      <div><b>{titles[power.type]}</b><span>{help}</span></div>
      {!looked && <button className="power-skip" onClick={onSkip}>Skip power</button>}
      {power.type === 'queen' && selection.length === 2 && <button className="power-confirm" onClick={onQueen}>Swap cards</button>}
      {power.type === 'black-king' && !looked && selection.length === 2 && <button className="power-confirm" onClick={onLook}>Look at both</button>}
      {looked && <button className="power-leave" onClick={() => onDecide(false)}>Leave them</button>}
      {looked && <button className="power-confirm" onClick={() => onDecide(true)}>Swap cards</button>}
    </div>
  )
}

function HostPanel({
  view,
  offline,
  nameOf,
  skipping,
  decide,
}: {
  view: GameView
  offline: PlayerId[]
  nameOf: (id: PlayerId) => string
  skipping: (id: PlayerId) => boolean
  decide: (decision: HostDecision, playerId: PlayerId) => void
}) {
  return (
    <div className="host-panel">
      <b>Host options</b>
      {offline.map((id) => {
        const player = view.players.find((candidate) => candidate.id === id)
        const hasPending = Boolean(player?.pendingCardCount) || view.pendingGives.some((give) => give.giverId === id)
        const isCurrent = view.currentPlayerId === id
        return (
          <div className="host-panel-row" key={id}>
            <span>{nameOf(id)} is offline{isCurrent ? ' and it’s their turn' : ''}{hasPending ? ' with cards to settle' : ''}</span>
            <div>
              {isCurrent && <button onClick={() => decide('forfeit-turn', id)}>Skip this turn</button>}
              {!skipping(id) && <button onClick={() => decide('skip-while-away', id)}>Skip until back</button>}
              {hasPending && <button onClick={() => decide('resolve-pending', id)}>Settle cards</button>}
              {view.seatOrder.length > 2 && !player?.protected && (
                <button
                  className="host-remove"
                  onClick={() => {
                    if (window.confirm(`Remove ${nameOf(id)} from this game? Their cards go to the bottom of the deck and they lose this game.`)) decide('remove', id)
                  }}
                >
                  Remove
                </button>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function ResultDialog({
  view,
  series,
  playerId,
  isHost,
  nameOf,
  onClose,
  onReady,
}: {
  view: GameView
  series: RoomSnapshot['series']
  playerId: PlayerId
  isHost: boolean
  nameOf: (id: PlayerId) => string
  onClose: () => void
  onReady: () => void
}) {
  // No game can start until the host extends or ends a series that reached its target.
  const needsDecision = series?.status === 'extension-pending'
  const result = view.result!
  const { score } = result
  const winners = score.winnerIds
  const headline = winners.includes(playerId)
    ? (winners.length > 1 ? `You tied for the win with ${winners.filter((id) => id !== playerId).map(nameOf).join(' & ')}.` : 'You won the game.')
    : `${winners.map(nameOf).join(' & ')} won.`
  const caller = score.callerId === playerId ? 'You' : nameOf(score.callerId)
  const detail = score.callerOutcome === 'won'
    ? `${caller} called Cambio with the lowest score.`
    : score.callerOutcome === 'lost-to-tie'
      ? `${caller} called Cambio but tied, so the tied players win.`
      : `${caller} called Cambio but someone was lower.`
  return (
    <div className="drawer-scrim result-scrim">
      <section className="round-result" role="dialog" aria-modal="true" aria-labelledby="round-result-title">
        <div className="eyebrow eyebrow--green"><Trophy size={14} /> Game complete</div>
        <h2 id="round-result-title">{headline}</h2>
        <p>{detail}{result.removedPlayerIds.length ? ` ${result.removedPlayerIds.map(nameOf).join(', ')} left the game and took the loss.` : ''}</p>
        <div className="score-list">
          {[...score.standings].sort((a, b) => a.score - b.score).map((standing) => (
            <div className={winners.includes(standing.playerId) ? 'winner' : ''} key={standing.playerId}>
              <span>{standing.playerId === playerId ? 'You' : nameOf(standing.playerId)}{standing.playerId === score.callerId ? ' · called' : ''}</span>
              <b>{standing.score}</b>
            </div>
          ))}
        </div>
        {series && <SeriesStandings series={series} playerId={playerId} nameOf={nameOf} />}
        {needsDecision && (
          <p className="result-note">
            {isHost ? 'Extend or end the series in the room before the next game.' : 'The host extends or ends the series in the room before the next game.'}
          </p>
        )}
        <div className="result-actions">
          {!needsDecision && <button className="button button--green" onClick={onReady}>Ready for next game</button>}
          <button className={`button ${needsDecision ? 'button--green' : 'button--ghost'}`} onClick={onClose}>Back to room</button>
        </div>
      </section>
    </div>
  )
}

/** Series wins for every current player, the target, and where the series stands. */
function SeriesStandings({ series, playerId, nameOf }: { series: SeriesView; playerId: PlayerId; nameOf: (id: PlayerId) => string }) {
  const who = (id: PlayerId) => (id === playerId ? 'You' : nameOf(id))
  const status = series.status === 'complete' ? `${who(series.winnerId!)} won the series`
    : series.status === 'extension-pending' ? 'Target reached'
      : series.status === 'tiebreak' ? 'Tiebreak'
        : `${series.gamesPlayed} game${series.gamesPlayed === 1 ? '' : 's'} played`
  const tag = (id: PlayerId) => series.status === 'complete' ? (id === series.winnerId ? ' · series winner' : '')
    : !series.leaderIds.includes(id) ? ''
      : series.status === 'tiebreak' ? ' · tiebreak' : series.status === 'extension-pending' ? ' · target reached' : ''
  const highlighted = (id: PlayerId) => series.status === 'complete' ? id === series.winnerId : series.status !== 'active' && series.leaderIds.includes(id)
  return (
    <>
      <div className="result-series">
        <b>Series {series.number} · first to {series.targetWins}</b>
        <span>{status}</span>
      </div>
      <div className="score-list score-list--compact" aria-label="Series standings">
        {[...series.standings].sort((a, b) => b.wins - a.wins).map((standing) => (
          <div className={highlighted(standing.playerId) ? 'winner' : ''} key={standing.playerId}>
            <span>{who(standing.playerId)}{tag(standing.playerId)}</span>
            <b>{standing.wins}</b>
          </div>
        ))}
      </div>
    </>
  )
}
