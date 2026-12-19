import type { CardSuit, CardValue } from '../../shared/engine/scoring'

export interface CardFace {
  value: CardValue
  suit: CardSuit
}

export function PlayingCard({
  card,
  hidden = false,
  mini = false,
  selected = false,
  onClick,
  label,
}: {
  card?: CardFace
  hidden?: boolean
  mini?: boolean
  selected?: boolean
  onClick?: () => void
  label?: string
}) {
  const red = card?.suit === '♥' || card?.suit === '♦'
  return (
    <button
      className={`playing-card ${hidden ? 'playing-card--hidden' : ''} ${mini ? 'playing-card--mini' : ''} ${selected ? 'playing-card--selected' : ''}`}
      onClick={onClick}
      disabled={!onClick}
      aria-label={label ?? (hidden ? 'Face-down card' : `${card?.value} of ${card?.suit}`)}
    >
      {hidden ? (
        <span className="card-back-pattern"><span><i>C</i></span></span>
      ) : (
        <>
          <span className={`card-corner ${red ? 'red' : ''}`}><b>{card?.value}</b><i>{card?.suit}</i></span>
          <span className={`card-suit ${red ? 'red' : ''}`}>{card?.suit}</span>
        </>
      )}
    </button>
  )
}
