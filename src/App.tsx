import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Check,
  ChevronRight,
  CircleHelp,
  Clock3,
  Copy,
  Crown,
  EyeOff,
  Link,
  LockKeyhole,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Swords,
  Trophy,
  UserRoundPlus,
  UsersRound,
  X,
  Zap,
} from 'lucide-react'
import { fetchRivalrySummary } from './data/rivalry'
import { scoreRound, type RoundScoreResult } from '../shared/engine/scoring'

type Screen = 'home' | 'room' | 'game' | 'stats'
type Suit = '♠' | '♥' | '♦' | '♣'
type CardValue = 'A' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K'

type CardData = {
  value: CardValue
  suit: Suit
}

type CardSlot = {
  id: string
  row: 0 | 1
  column: number
  card: CardData | null
}

type PlayerId = 'you' | 'mia' | 'noor' | 'jamie'
type OpponentId = Exclude<PlayerId, 'you'>
type CardTarget = { playerId: PlayerId; slotId: string }
type PowerMode = {
  type: 'own-peek' | 'opponent-peek' | 'queen' | 'black-king'
  selected: CardTarget[]
  revealed: boolean
}
type MatchWindow = { rank: CardValue; sequence: number }
type MatchFlow =
  | { type: 'penalty-placement'; revealedTarget: CardTarget; penaltyCard: CardData }
  | { type: 'give-card'; opponentId: OpponentId }
  | { type: 'recipient-placement'; opponentId: OpponentId; card: CardData }

const suits: Suit[] = ['♠', '♥', '♦', '♣']
const values: CardValue[] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']

const initialHand = (count: number, prefix = 'you', offset = 0): CardSlot[] => {
  const columns = count / 2
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-slot-${index}`,
    row: index < columns ? 0 : 1,
    column: index % columns,
    card: {
      value: values[(index * 4 + 2 + offset) % values.length],
      suit: suits[(index + offset) % suits.length],
    },
  }))
}

const drawCards: CardData[] = [
  { value: 'J', suit: '♠' },
  { value: 'Q', suit: '♥' },
  { value: 'K', suit: '♣' },
  { value: 'K', suit: '♥' },
  { value: '7', suit: '♥' },
  { value: '8', suit: '♣' },
  { value: '9', suit: '♠' },
  { value: '10', suit: '♦' },
  { value: '3', suit: '♦' },
  { value: 'A', suit: '♥' },
]

const people = [
  { name: 'You', initial: 'S', color: '#ec6b45', ready: true },
  { name: 'Mia', initial: 'M', color: '#547ea8', ready: true },
  { name: 'Noor', initial: 'N', color: '#ac6b8f', ready: true },
  { name: 'Jamie', initial: 'J', color: '#8f7842', ready: true },
]

function Logo({ dark = false }: { dark?: boolean }) {
  return (
    <div className={`logo ${dark ? 'logo--dark' : ''}`} aria-label="Cambio home">
      <span className="logo-mark"><span>C</span></span>
      <span>CAMBIO</span>
    </div>
  )
}

function Avatar({ person, small = false }: { person: typeof people[number]; small?: boolean }) {
  return (
    <span className={`avatar ${small ? 'avatar--small' : ''}`} style={{ background: person.color }}>
      {person.initial}
    </span>
  )
}

function PlayingCard({
  card,
  hidden = false,
  mini = false,
  selected = false,
  onClick,
  label,
}: {
  card?: CardData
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
        <span className="card-back-pattern"><span>C</span></span>
      ) : (
        <>
          <span className={`card-corner ${red ? 'red' : ''}`}><b>{card?.value}</b><i>{card?.suit}</i></span>
          <span className={`card-suit ${red ? 'red' : ''}`}>{card?.suit}</span>
        </>
      )}
    </button>
  )
}

function Home({ onCreate, onStats }: { onCreate: () => void; onStats: () => void }) {
  return (
    <main className="home-shell">
      <nav className="home-nav">
        <Logo dark />
        <div className="home-nav-links">
          <button onClick={onStats}>Leaderboard</button>
          <button>How to play</button>
          <div className="avatar avatar--nav">S</div>
        </div>
      </nav>

      <section className="hero">
        <div className="hero-copy">
          <div className="eyebrow"><span>♣</span> Your table. Your rules.</div>
          <h1>Read the room.<br /><em>Remember your cards.</em></h1>
          <p className="hero-lede">The beautifully simple memory game where every card matters. Create a room, invite your friends, and see who really knows what’s on the table.</p>
          <div className="hero-actions">
            <button className="button button--coral button--large" onClick={onCreate}>Create a game <ArrowRight size={18} /></button>
            <button className="text-button">Join with a code <ChevronRight size={17} /></button>
          </div>
          <div className="social-proof">
            <div className="stacked-avatars">
              {people.slice(1).map((p) => <Avatar key={p.name} person={p} small />)}
            </div>
            <span>Built for game night, wherever you are.</span>
          </div>
        </div>

        <div className="hero-art" aria-label="A hand of Cambio cards">
          <div className="sunburst" />
          <div className="float-card float-card--one"><PlayingCard card={{ value: 'K', suit: '♣' }} /></div>
          <div className="float-card float-card--two"><PlayingCard hidden /></div>
          <div className="float-card float-card--three"><PlayingCard card={{ value: '7', suit: '♥' }} /></div>
          <div className="spark spark--one">✦</div>
          <div className="spark spark--two">✦</div>
          <div className="hero-note"><Zap size={16} fill="currentColor" /> Trust your memory</div>
        </div>
      </section>

      <section className="how-strip">
        <div><span>01</span><b>Make a room</b><p>Pick your hand size and house rules.</p></div>
        <i />
        <div><span>02</span><b>Invite friends</b><p>Share one link. No downloads needed.</p></div>
        <i />
        <div><span>03</span><b>Lowest score wins</b><p>Swap, spy, and call Cambio at the right time.</p></div>
      </section>
    </main>
  )
}

function Room({
  handSize,
  setHandSize,
  onBack,
  onStart,
}: {
  handSize: number
  setHandSize: (size: number) => void
  onBack: () => void
  onStart: () => void
}) {
  const [copied, setCopied] = useState(false)
  const [advanced, setAdvanced] = useState(false)

  const copyInvite = () => {
    navigator.clipboard?.writeText('https://cambio.sahilsaboo.com/room/MINT-FOX')
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  return (
    <main className="paper-shell">
      <nav className="inner-nav">
        <Logo dark />
        <button className="icon-label-button" onClick={onBack}><ArrowLeft size={17} /> Leave room</button>
      </nav>

      <section className="room-wrap">
        <header className="room-header">
          <div>
            <div className="eyebrow eyebrow--green"><span>●</span> Private room</div>
            <h1>Friday night Cambio</h1>
            <p>Get everyone in, choose your rules, then deal.</p>
          </div>
          <div className="room-code">
            <span>ROOM CODE</span>
            <b>MINT–FOX</b>
            <button onClick={copyInvite}>{copied ? <Check size={18} /> : <Copy size={18} />}</button>
          </div>
        </header>

        <div className="room-grid">
          <section className="panel players-panel">
            <div className="panel-title"><span><UsersRound size={20} /> Players</span><small>4 / 8</small></div>
            <div className="player-list">
              {people.map((person, index) => (
                <div className="player-row" key={person.name}>
                  <Avatar person={person} />
                  <div><b>{person.name}</b><span>{index === 0 ? 'Host' : 'Ready to play'}</span></div>
                  {index === 0 ? <Crown className="host-crown" size={18} /> : <span className="ready-check"><Check size={14} /></span>}
                </div>
              ))}
            </div>
            <button className="invite-button" onClick={copyInvite}><UserRoundPlus size={18} /> Invite another friend <Link size={15} /></button>
          </section>

          <section className="panel rules-panel">
            <div className="panel-title"><span><Settings2 size={20} /> House rules</span><small>Saved for next time</small></div>
            <div className="rule-control">
              <label>Starting cards <span>Cards dealt face-down to each player</span></label>
              <div className="segmented">
                {[4, 6, 8, 10].map((size) => (
                  <button className={handSize === size ? 'active' : ''} key={size} onClick={() => setHandSize(size)}>{size}</button>
                ))}
              </div>
              <label className="custom-count">
                <span>Other even starting amount</span>
                <select
                  aria-label="Starting card count"
                  value={handSize}
                  onChange={(event) => setHandSize(Number(event.target.value))}
                >
                  {[2, 4, 6, 8, 10, 12].map((size) => <option key={size} value={size}>{size} cards</option>)}
                </select>
              </label>
            </div>
            <div className="rule-line">
              <span className="rule-icon"><EyeOff size={19} /></span>
              <div><b>Pre-game peek</b><span>No one sees their cards before play begins</span></div>
              <span className="off-pill">OFF</span>
            </div>
            <div className="rule-line">
              <span className="rule-icon"><Clock3 size={19} /></span>
              <div><b>Turn timer</b><span>Keep the game moving</span></div>
              <select aria-label="Turn timer" defaultValue="60"><option value="off">Off</option><option value="30">30 sec</option><option value="60">60 sec</option></select>
            </div>
            <button className="advanced-button" onClick={() => setAdvanced(!advanced)}>Card powers & scoring <ChevronRight className={advanced ? 'rotate' : ''} size={17} /></button>
            {advanced && (
              <div className="advanced-copy">
                <CircleHelp size={16} /> 7/8 peek at your card; 9/10 peek at another player; J skips; Q and black K swap.
              </div>
            )}
          </section>
        </div>

        <div className="room-footer">
          <div><ShieldCheck size={18} /><span>Only the host can start the game</span></div>
          <button className="button button--green button--large" onClick={onStart}>Deal {handSize} cards <Sparkles size={17} /></button>
        </div>
      </section>
    </main>
  )
}

function Opponent({
  person,
  playerId,
  position,
  slots,
  powerMode,
  matchWindow,
  matchFlow,
  skipped,
  onCardClick,
  onEmptySlotClick,
}: {
  person: typeof people[number]
  playerId: OpponentId
  position: string
  slots: CardSlot[]
  powerMode: PowerMode | null
  matchWindow: MatchWindow | null
  matchFlow: MatchFlow | null
  skipped: boolean
  onCardClick: (target: CardTarget) => void
  onEmptySlotClick: (playerId: OpponentId, slotId: string) => void
}) {
  const columns = Math.max(...slots.map((slot) => slot.column)) + 1
  const cardCount = slots.filter((slot) => slot.card).length
  const isSelected = (slotId: string) => powerMode?.selected.some((target) => target.playerId === playerId && target.slotId === slotId) ?? false
  const isRevealed = (slotId: string) =>
    ((powerMode?.type === 'black-king' || powerMode?.type === 'opponent-peek') && powerMode.revealed && isSelected(slotId)) ||
    (matchFlow?.type === 'penalty-placement' && matchFlow.revealedTarget.playerId === playerId && matchFlow.revealedTarget.slotId === slotId)
  const canAttemptMatch = Boolean(matchWindow && !matchFlow && !powerMode)
  const canPlaceHere = matchFlow?.type === 'recipient-placement' && matchFlow.opponentId === playerId
  const canUsePowerHere = Boolean(powerMode && powerMode.type !== 'own-peek')
  return (
    <div className={`opponent opponent--${position} ${skipped ? 'opponent--skipped' : ''}`}>
      <div className="opponent-info"><Avatar person={person} small /><span><b>{person.name}</b><small>{skipped ? 'Turn skipped' : `${cardCount} cards`}</small></span></div>
      <div className="opponent-hand card-board" style={{ '--card-columns': columns } as React.CSSProperties}>
        {slots.map((slot) => (
          <span className={`card-slot ${slot.card ? '' : 'card-slot--empty'}`} key={slot.id} style={{ gridColumn: slot.column + 1, gridRow: slot.row + 1 }}>
            {slot.card && <PlayingCard card={slot.card} hidden={!isRevealed(slot.id)} mini selected={isSelected(slot.id)} onClick={(canUsePowerHere || canAttemptMatch) ? () => onCardClick({ playerId, slotId: slot.id }) : undefined} />}
            {!slot.card && canPlaceHere && <button className="empty-slot-target" onClick={() => onEmptySlotClick(playerId, slot.id)} aria-label={`Place card in ${person.name}'s empty slot`}><span>+</span></button>}
          </span>
        ))}
      </div>
    </div>
  )
}

function Game({ handSize, onExit, onStats }: { handSize: number; onExit: () => void; onStats: () => void }) {
  const [boards, setBoards] = useState<Record<PlayerId, CardSlot[]>>(() => ({
    you: initialHand(handSize, 'you', 0),
    mia: initialHand(handSize, 'mia', 1),
    noor: initialHand(handSize, 'noor', 2),
    jamie: initialHand(handSize, 'jamie', 3),
  }))
  const [discardPile, setDiscardPile] = useState<CardData[]>([{ value: '9', suit: '♦' }])
  const [drawIndex, setDrawIndex] = useState(0)
  const [drawn, setDrawn] = useState<CardData | null>(null)
  const [drawnFromDiscard, setDrawnFromDiscard] = useState(false)
  const [turn, setTurn] = useState(0)
  const [toast, setToast] = useState('Your turn — draw a card')
  const [menu, setMenu] = useState(false)
  const [cambioCalled, setCambioCalled] = useState(false)
  const [powerMode, setPowerMode] = useState<PowerMode | null>(null)
  const [skippedPlayer, setSkippedPlayer] = useState<PlayerId | null>(null)
  const [matchWindow, setMatchWindow] = useState<MatchWindow | null>(null)
  const [matchFlow, setMatchFlow] = useState<MatchFlow | null>(null)
  const [finalTurnIndex, setFinalTurnIndex] = useState<number | null>(null)
  const [roundResult, setRoundResult] = useState<RoundScoreResult | null>(null)

  const columns = Math.max(...boards.you.map((slot) => slot.column)) + 1
  const ownCardCount = boards.you.filter((slot) => slot.card).length
  const discard = discardPile[discardPile.length - 1]
  const visibleDiscards = discardPile.slice(-3)
  const previousDiscard = discardPile[discardPile.length - 2]

  const addToDiscardPile = (card: CardData) => {
    setDiscardPile((current) => [...current, card])
  }

  const draw = (fromDiscard = false) => {
    if (drawn || powerMode || matchFlow || cambioCalled) return
    if (fromDiscard && !discard) return
    setMatchWindow(null)
    const next = fromDiscard ? discard : drawCards[drawIndex % drawCards.length]
    setDrawn(next)
    setDrawnFromDiscard(fromDiscard)
    if (fromDiscard) setDiscardPile((current) => current.slice(0, -1))
    if (!fromDiscard) setDrawIndex((value) => value + 1)
    setToast(fromDiscard ? 'Choose one of your cards to replace' : 'Swap this card, or discard it to use its power')
  }

  const finishTurn = (message: string) => {
    setTurn((value) => value + 1)
    setToast(message)
    window.setTimeout(() => setToast('Your turn — draw a card'), 900)
  }

  const openMatchWindow = (card: CardData) => {
    setMatchWindow((current) => ({ rank: card.value, sequence: (current?.sequence ?? 0) + 1 }))
  }

  const swapCard = (slotId: string) => {
    if (!drawn) {
      setToast('Cards stay hidden — draw from the deck or discard pile first')
      return
    }
    const slot = boards.you.find((candidate) => candidate.id === slotId)
    if (!slot?.card) return
    const oldCard = slot.card
    setBoards((current) => ({
      ...current,
      you: current.you.map((candidate) => candidate.id === slotId ? { ...candidate, card: drawn } : candidate),
    }))
    addToDiscardPile(oldCard)
    openMatchWindow(oldCard)
    setDrawn(null)
    setDrawnFromDiscard(false)
    finishTurn('Swapped! The table is taking its turns…')
  }

  const selectPowerCard = (target: CardTarget) => {
    if (!powerMode || powerMode.revealed) return
    const slot = boards[target.playerId].find((candidate) => candidate.id === target.slotId)
    if (!slot?.card) return

    if (powerMode.type === 'own-peek' || powerMode.type === 'opponent-peek') {
      const validTarget = powerMode.type === 'own-peek' ? target.playerId === 'you' : target.playerId !== 'you'
      if (!validTarget) {
        setToast(powerMode.type === 'own-peek' ? 'Choose one of your own cards' : 'Choose a card belonging to another player')
        return
      }
      setPowerMode({ ...powerMode, selected: [target], revealed: true })
      setToast('Private view — only you can see this card. Remember it, then finish the power')
      return
    }

    const alreadySelected = powerMode.selected.some((candidate) => candidate.playerId === target.playerId && candidate.slotId === target.slotId)
    if (alreadySelected) {
      setPowerMode({ ...powerMode, selected: powerMode.selected.filter((candidate) => candidate.playerId !== target.playerId || candidate.slotId !== target.slotId) })
      return
    }

    const withoutSamePlayer = powerMode.selected.filter((candidate) => candidate.playerId !== target.playerId)
    const selected = [...withoutSamePlayer, target].slice(-2)
    setPowerMode({ ...powerMode, selected, revealed: powerMode.type === 'black-king' && selected.length === 2 })
    setToast(selected.length === 1 ? 'Now choose one card belonging to a different player' : powerMode.type === 'queen' ? 'Ready to swap these two cards without revealing them' : 'Only you can see these cards — swap them or leave them')
  }

  const finishPower = (swap: boolean) => {
    if (!powerMode || (powerMode.type !== 'queen' && powerMode.type !== 'black-king') || powerMode.selected.length !== 2) return
    const [first, second] = powerMode.selected
    if (swap) {
      const firstCard = boards[first.playerId].find((slot) => slot.id === first.slotId)?.card
      const secondCard = boards[second.playerId].find((slot) => slot.id === second.slotId)?.card
      if (firstCard && secondCard) {
        setBoards((current) => ({
          ...current,
          [first.playerId]: current[first.playerId].map((slot) => slot.id === first.slotId ? { ...slot, card: secondCard } : slot),
          [second.playerId]: current[second.playerId].map((slot) => slot.id === second.slotId ? { ...slot, card: firstCard } : slot),
        }))
      }
    }
    setPowerMode(null)
    finishTurn(swap ? 'Cards swapped. The table is taking its turns…' : 'Power skipped. The table is taking its turns…')
  }

  const skipPower = () => {
    setPowerMode(null)
    finishTurn('Power skipped. The table is taking its turns…')
  }

  const finishPeekPower = () => {
    if (!powerMode || (powerMode.type !== 'own-peek' && powerMode.type !== 'opponent-peek') || !powerMode.revealed) return
    setPowerMode(null)
    finishTurn('Card memorized. The table is taking its turns…')
  }

  const attemptMatch = (target: CardTarget) => {
    if (!matchWindow || matchFlow || powerMode || drawn) return
    const slot = boards[target.playerId].find((candidate) => candidate.id === target.slotId)
    if (!slot?.card) return

    if (slot.card.value === matchWindow.rank) {
      const matchedCard = slot.card
      setBoards((current) => ({
        ...current,
        [target.playerId]: current[target.playerId].map((candidate) => candidate.id === target.slotId ? { ...candidate, card: null } : candidate),
      }))
      addToDiscardPile(matchedCard)

      if (target.playerId === 'you') {
        setToast(`Correct match — your ${matchedCard.value} is gone and its position stays empty`)
      } else {
        setMatchFlow({ type: 'give-card', opponentId: target.playerId })
        const opponentName = people[{ mia: 1, noor: 2, jamie: 3 }[target.playerId]].name
        setToast(`Correct match on ${opponentName} — choose one of your cards to give them`)
      }
      return
    }

    const penaltyCard = drawCards[drawIndex % drawCards.length]
    setDrawIndex((value) => value + 1)
    setMatchFlow({ type: 'penalty-placement', revealedTarget: target, penaltyCard })
    setToast(`Not a match — that was ${slot.card.value}. Place your new face-down penalty card`)
  }

  const chooseCardToGive = (slotId: string) => {
    if (matchFlow?.type !== 'give-card') return
    const slot = boards.you.find((candidate) => candidate.id === slotId)
    if (!slot?.card) return
    const recipient = matchFlow.opponentId
    const card = slot.card
    setBoards((current) => ({
      ...current,
      you: current.you.map((candidate) => candidate.id === slotId ? { ...candidate, card: null } : candidate),
    }))
    setMatchFlow({ type: 'recipient-placement', opponentId: recipient, card })
    const opponentName = people[{ mia: 1, noor: 2, jamie: 3 }[recipient]].name
    setToast(`${opponentName} now chooses where your face-down card is placed`)
  }

  const placeCard = (playerId: PlayerId, card: CardData, slotId?: string, row?: 0 | 1) => {
    setBoards((current) => {
      const slots = current[playerId]
      if (slotId) {
        return {
          ...current,
          [playerId]: slots.map((slot) => slot.id === slotId && !slot.card ? { ...slot, card } : slot),
        }
      }

      const targetRow = row ?? 0
      const rowColumns = slots.filter((slot) => slot.row === targetRow).map((slot) => slot.column)
      const nextColumn = (rowColumns.length ? Math.max(...rowColumns) : -1) + 1
      const newSlot: CardSlot = {
        id: `${playerId}-extra-${Date.now()}-${nextColumn}`,
        row: targetRow,
        column: nextColumn,
        card,
      }
      return { ...current, [playerId]: [...slots, newSlot] }
    })
  }

  const placePendingCard = (playerId: PlayerId, slotId?: string, row?: 0 | 1) => {
    if (matchFlow?.type === 'penalty-placement' && playerId === 'you') {
      placeCard('you', matchFlow.penaltyCard, slotId, row)
      setMatchFlow(null)
      setToast('Penalty placed face-down. Matching remains open until the next draw')
      return
    }
    if (matchFlow?.type === 'recipient-placement' && playerId === matchFlow.opponentId) {
      placeCard(playerId, matchFlow.card, slotId, row)
      const opponentName = people[{ mia: 1, noor: 2, jamie: 3 }[playerId]].name
      setMatchFlow(null)
      setToast(`${opponentName} placed the transferred card. Matching is still open`)
    }
  }

  const handleCardClick = (target: CardTarget) => {
    if (powerMode) {
      selectPowerCard(target)
      return
    }
    if (matchFlow?.type === 'give-card' && target.playerId === 'you') {
      chooseCardToGive(target.slotId)
      return
    }
    attemptMatch(target)
  }

  const discardDrawn = () => {
    if (!drawn) return
    if (drawnFromDiscard) {
      setToast('A card taken from the discard pile must replace one of your cards')
      return
    }
    const discarded = drawn
    addToDiscardPile(discarded)
    openMatchWindow(discarded)
    setDrawn(null)
    setDrawnFromDiscard(false)

    if (discarded.value === 'J') {
      setSkippedPlayer('mia')
      setToast('Jack played — Mia’s next turn is skipped')
      window.setTimeout(() => setSkippedPlayer(null), 1800)
      finishTurn('Jack played — Mia’s next turn is skipped')
      return
    }
    if (discarded.value === 'Q') {
      setPowerMode({ type: 'queen', selected: [], revealed: false })
      setToast('Queen power — choose one card from each of two different players')
      return
    }
    if (discarded.value === 'K' && (discarded.suit === '♠' || discarded.suit === '♣')) {
      setPowerMode({ type: 'black-king', selected: [], revealed: false })
      setToast('Black King power — choose one card from each of two different players')
      return
    }
    if (discarded.value === 'K') {
      finishTurn('Red King discarded — no power, worth −1 point')
      return
    }
    if (discarded.value === '7' || discarded.value === '8') {
      setPowerMode({ type: 'own-peek', selected: [], revealed: false })
      setToast(`${discarded.value} power — choose one of your own cards to view privately`)
      return
    }
    if (discarded.value === '9' || discarded.value === '10') {
      setPowerMode({ type: 'opponent-peek', selected: [], revealed: false })
      setToast(`${discarded.value} power — choose one opponent card to view privately`)
      return
    }
    finishTurn('Discarded. The table is taking its turns…')
  }

  const callCambio = () => {
    if (drawn || powerMode || matchFlow || cambioCalled) return
    setCambioCalled(true)
    setMatchWindow(null)
    setFinalTurnIndex(0)
    setToast('Cambio called — Mia begins the final turns. Your cards are protected')
  }

  const advanceFinalTurn = () => {
    if (finalTurnIndex === null) return
    if (finalTurnIndex < 2) {
      const nextIndex = finalTurnIndex + 1
      setFinalTurnIndex(nextIndex)
      setToast(`${people[nextIndex + 1].name} begins their final turn`)
      return
    }

    const result = scoreRound('you', (Object.entries(boards) as [PlayerId, CardSlot[]][]).map(([playerId, slots]) => ({
      playerId,
      cards: slots.map((slot) => slot.card),
    })))
    setRoundResult(result)
    setFinalTurnIndex(null)
    setToast('Round complete — scores revealed')
  }

  const isPeekPower = powerMode?.type === 'own-peek' || powerMode?.type === 'opponent-peek'
  const powerTitle = powerMode?.type === 'own-peek'
    ? '7 / 8 · Private self peek'
    : powerMode?.type === 'opponent-peek'
      ? '9 / 10 · Private opponent peek'
      : powerMode?.type === 'queen'
        ? 'Queen · Blind swap'
        : 'Black King · Look & swap'

  return (
    <main className="game-shell">
      <nav className="game-nav">
        <Logo />
        <div className="turn-status"><span className="pulse-dot" /><b>Round 1</b><small>Turn {turn + 7}</small></div>
        <div className="game-nav-actions">
          <button onClick={() => setMenu(true)}><CircleHelp size={18} /> Rules</button>
          <button onClick={onStats}><BarChart3 size={18} /> Score</button>
          <button className="round-avatar">S</button>
        </div>
      </nav>

      <section className="game-table">
        <Opponent person={people[1]} playerId="mia" position="top" slots={boards.mia} powerMode={powerMode} matchWindow={matchWindow} matchFlow={matchFlow} skipped={skippedPlayer === 'mia'} onCardClick={handleCardClick} onEmptySlotClick={(playerId, slotId) => placePendingCard(playerId, slotId)} />
        <Opponent person={people[2]} playerId="noor" position="left" slots={boards.noor} powerMode={powerMode} matchWindow={matchWindow} matchFlow={matchFlow} skipped={skippedPlayer === 'noor'} onCardClick={handleCardClick} onEmptySlotClick={(playerId, slotId) => placePendingCard(playerId, slotId)} />
        <Opponent person={people[3]} playerId="jamie" position="right" slots={boards.jamie} powerMode={powerMode} matchWindow={matchWindow} matchFlow={matchFlow} skipped={skippedPlayer === 'jamie'} onCardClick={handleCardClick} onEmptySlotClick={(playerId, slotId) => placePendingCard(playerId, slotId)} />

        <div className="table-center">
          <div className="pile-wrap">
            <span>DRAW PILE</span>
            <div className="deck-stack">
              <span /><span />
              <PlayingCard hidden onClick={() => draw(false)} label="Draw from deck" />
              <b>{42 - drawIndex}</b>
            </div>
          </div>
          <div className="pile-wrap discard-pile-wrap">
            <span>DISCARD</span>
            <div
              className={`discard-stack ${visibleDiscards.length === 0 ? 'discard-stack--empty' : ''}`}
              role="group"
              aria-label={discard
                ? `Discard pile. Top card ${discard.value} ${discard.suit}${previousDiscard ? `. Previous card ${previousDiscard.value} ${previousDiscard.suit}` : ''}`
                : 'Discard pile is temporarily empty'}
            >
              {visibleDiscards.map((card, index) => {
                const isTop = index === visibleDiscards.length - 1
                const distanceFromTop = visibleDiscards.length - 1 - index
                const pilePositions = [
                  { x: 0, y: 0, rotation: -1.5 },
                  { x: -20, y: -3, rotation: -4 },
                  { x: 5, y: 5, rotation: 4.5 },
                ]
                const position = pilePositions[distanceFromTop]
                return (
                  <span
                    className={`discard-layer ${isTop ? 'discard-layer--top' : ''} ${distanceFromTop === 1 ? 'discard-layer--previous' : ''}`}
                    key={`${discardPile.length - visibleDiscards.length + index}-${card.value}-${card.suit}`}
                    style={{
                      '--discard-x': `${position.x}px`,
                      '--discard-y': `${position.y}px`,
                      '--discard-rotation': `${position.rotation}deg`,
                      '--discard-layer': index,
                    } as React.CSSProperties}
                  >
                    <PlayingCard
                      card={card}
                      onClick={isTop ? () => draw(true) : undefined}
                      label={isTop ? `Take top discard, ${card.value} of ${card.suit}` : `Earlier discard, ${card.value} of ${card.suit}`}
                    />
                  </span>
                )
              })}
              {visibleDiscards.length === 0 && <span className="discard-empty-copy">In hand</span>}
            </div>
            <small className="previous-discard" aria-live="polite">
              {previousDiscard ? <>Previous <b>{previousDiscard.value}{previousDiscard.suit}</b></> : 'No previous card yet'}
            </small>
          </div>
          {drawn && (
            <div className="drawn-card">
              <span>YOUR DRAW</span>
              <PlayingCard card={drawn} onClick={discardDrawn} label="Discard drawn card" />
              <small>{drawnFromDiscard ? 'Must swap' : 'Tap to discard'}</small>
            </div>
          )}
        </div>

        <div className="your-area">
          <div className="your-label"><Avatar person={people[0]} small /><span><b>Your cards</b><small>{ownCardCount} cards · {boards.you.length - ownCardCount} empty</small></span></div>
          <div className="your-hand card-board" style={{ '--card-columns': columns } as React.CSSProperties}>
            {boards.you.map((slot) => {
              const selected = powerMode?.selected.some((target) => target.playerId === 'you' && target.slotId === slot.id) ?? false
              const revealed = ((powerMode?.type === 'black-king' || powerMode?.type === 'own-peek') && powerMode.revealed && selected) ||
                (matchFlow?.type === 'penalty-placement' && matchFlow.revealedTarget.playerId === 'you' && matchFlow.revealedTarget.slotId === slot.id)
              const canAttemptMatch = Boolean(matchWindow && !matchFlow && !powerMode && !drawn)
              const canGiveCard = matchFlow?.type === 'give-card'
              const canPlacePenalty = !slot.card && matchFlow?.type === 'penalty-placement'
              const canUsePowerHere = Boolean(powerMode && powerMode.type !== 'opponent-peek')
              return (
              <span className={`card-slot ${slot.card ? '' : 'card-slot--empty'}`} key={slot.id} style={{ gridColumn: slot.column + 1, gridRow: slot.row + 1 }}>
                {slot.card && (
                  <PlayingCard
                    hidden={!revealed}
                    card={slot.card}
                    mini
                    selected={selected || Boolean(drawn) || Boolean(canGiveCard)}
                    onClick={powerMode
                      ? (canUsePowerHere ? () => handleCardClick({ playerId: 'you', slotId: slot.id }) : undefined)
                      : ((canAttemptMatch || canGiveCard) ? () => handleCardClick({ playerId: 'you', slotId: slot.id }) : () => swapCard(slot.id))}
                    label={`Your face-down card in row ${slot.row + 1}, column ${slot.column + 1}`}
                  />
                )}
                {canPlacePenalty && <button className="empty-slot-target" onClick={() => placePendingCard('you', slot.id)} aria-label={`Place penalty card in empty row ${slot.row + 1}, column ${slot.column + 1}`}><span>+</span></button>}
              </span>
              )
            })}
          </div>
          <button className={`cambio-button ${cambioCalled ? 'called' : ''}`} onClick={callCambio} disabled={cambioCalled || Boolean(drawn) || Boolean(powerMode) || Boolean(matchFlow)}>
            {cambioCalled ? <><Check size={18} /> Cambio called</> : <>Call Cambio</>}
          </button>
        </div>

        {matchWindow && (
          <div className="match-window-badge">
            <span className="pulse-dot" />
            <b>Match open: {matchWindow.rank}s</b>
            <small>Closes on the next draw</small>
          </div>
        )}

        <div className="game-toast"><span>{drawn ? '02' : '01'}</span>{toast}</div>

        {powerMode && (
          <div className="power-tray">
            <div>
              <b>{powerTitle}</b>
              <span>{isPeekPower
                ? (powerMode.revealed ? 'Visible only to you · remember this card' : 'Choose one eligible card · only you will see it')
                : `${powerMode.selected.length}/2 cards selected · one card per player`}</span>
            </div>
            {!powerMode.revealed && <button className="power-skip" onClick={skipPower}>Skip power</button>}
            {!isPeekPower && powerMode.selected.length === 2 && (
              <button className="power-confirm" onClick={() => finishPower(true)}>Swap cards</button>
            )}
            {powerMode.type === 'black-king' && powerMode.revealed && (
              <button className="power-leave" onClick={() => finishPower(false)}>Leave them</button>
            )}
            {isPeekPower && powerMode.revealed && (
              <button className="power-confirm" onClick={finishPeekPower}>Done</button>
            )}
          </div>
        )}

        {matchFlow && (
          <div className="match-tray">
            {matchFlow.type === 'penalty-placement' && (
              <>
                <div><b>Place your penalty card</b><span>Choose an empty position, or add a new position to either row.</span></div>
                <button onClick={() => placePendingCard('you', undefined, 0)}>New top position</button>
                <button onClick={() => placePendingCard('you', undefined, 1)}>New bottom position</button>
              </>
            )}
            {matchFlow.type === 'give-card' && (
              <div><b>Choose one of your cards</b><span>It will be given face-down to {people[{ mia: 1, noor: 2, jamie: 3 }[matchFlow.opponentId]].name}.</span></div>
            )}
            {matchFlow.type === 'recipient-placement' && (
              <>
                <div><b>{people[{ mia: 1, noor: 2, jamie: 3 }[matchFlow.opponentId]].name} chooses a position</b><span>Recipient view is simulated here. Choose an empty position or add a new one.</span></div>
                <button onClick={() => placePendingCard(matchFlow.opponentId, undefined, 0)}>New top position</button>
                <button onClick={() => placePendingCard(matchFlow.opponentId, undefined, 1)}>New bottom position</button>
              </>
            )}
          </div>
        )}

        {cambioCalled && finalTurnIndex !== null && (
          <div className="final-turn-tray">
            <div><b>Final turns · {finalTurnIndex + 1} of 3</b><span>{people[finalTurnIndex + 1].name} may complete one last turn. Your cards are protected.</span></div>
            <button onClick={advanceFinalTurn}>{finalTurnIndex === 2 ? 'Reveal scores' : `Finish ${people[finalTurnIndex + 1].name}’s turn`}</button>
          </div>
        )}
      </section>

      {roundResult && (
        <div className="drawer-scrim result-scrim">
          <section className="round-result" role="dialog" aria-modal="true" aria-labelledby="round-result-title">
            <div className="eyebrow eyebrow--green"><Trophy size={14} /> Game complete</div>
            <h2 id="round-result-title">{roundResult.winnerIds.includes('you') ? 'You won the game.' : `${roundResult.winnerIds.map((id) => people[{ you: 0, mia: 1, noor: 2, jamie: 3 }[id as PlayerId]].name).join(' & ')} won.`}</h2>
            <p>{roundResult.callerOutcome === 'won' ? 'You called Cambio with the unique lowest score.' : 'The Cambio caller did not finish uniquely lowest.'}</p>
            <div className="score-list">
              {roundResult.standings.map((standing) => (
                <div className={roundResult.winnerIds.includes(standing.playerId) ? 'winner' : ''} key={standing.playerId}>
                  <span>{people[{ you: 0, mia: 1, noor: 2, jamie: 3 }[standing.playerId as PlayerId]].name}</span>
                  <b>{standing.score}</b>
                </div>
              ))}
            </div>
            <button className="button button--green" onClick={onExit}>Back to room</button>
          </section>
        </div>
      )}

      {menu && (
        <div className="drawer-scrim" onClick={() => setMenu(false)}>
          <aside className="rules-drawer" onClick={(event) => event.stopPropagation()}>
            <button className="drawer-close" onClick={() => setMenu(false)}><X size={20} /></button>
            <div className="eyebrow eyebrow--green">HOUSE RULES</div>
            <h2>Friday night rules</h2>
            <p>This room uses {handSize} starting cards and skips the pre-game peek.</p>
            <div className="drawer-rule"><b>7 or 8</b><span>Look at one of your own cards</span></div>
            <div className="drawer-rule"><b>9 or 10</b><span>Look at another player’s card</span></div>
            <div className="drawer-rule"><b>J</b><span>Skip the next player’s turn</span></div>
            <div className="drawer-rule"><b>Q</b><span>Optionally blind-swap one card each from two players</span></div>
            <div className="drawer-rule"><b>Black K</b><span>Privately view one card each from two players, then swap or leave them</span></div>
            <div className="drawer-rule"><b>Red K</b><span>No power · worth −1 point</span></div>
            <div className="drawer-note"><CircleHelp size={18} /> Powers only activate when the drawn card itself is immediately discarded.</div>
            <button className="button button--green" onClick={onExit}>Back to lobby</button>
          </aside>
        </div>
      )}
    </main>
  )
}

function Stats({ onBack }: { onBack: () => void }) {
  const [rivals, setRivals] = useState([
    { name: 'Mia', games: 18, gameWins: 11, gameLosses: 7, matches: 6, matchWins: 4, matchLosses: 2, rate: 61, color: '#547ea8' },
    { name: 'Noor', games: 14, gameWins: 6, gameLosses: 8, matches: 5, matchWins: 2, matchLosses: 3, rate: 43, color: '#ac6b8f' },
    { name: 'Jamie', games: 9, gameWins: 7, gameLosses: 2, matches: 3, matchWins: 3, matchLosses: 0, rate: 78, color: '#8f7842' },
  ])
  const [liveData, setLiveData] = useState(false)

  useEffect(() => {
    const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
    const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY
    if (!supabaseUrl || !anonKey) return
    let cancelled = false
    fetchRivalrySummary({ supabaseUrl, anonKey }, 'Sahil').then((rows) => {
      if (cancelled) return
      const colors = ['#547ea8', '#ac6b8f', '#8f7842', '#4f8b75']
      setRivals(rows.map((row, index) => ({
        name: row.opponentName,
        games: row.gamesPlayed,
        gameWins: row.gameWins,
        gameLosses: row.gameLosses,
        matches: row.matchesPlayed,
        matchWins: row.matchWins,
        matchLosses: row.matchLosses,
        rate: row.gamesPlayed ? Math.round((row.gameWins / row.gamesPlayed) * 100) : 0,
        color: colors[index % colors.length],
      })))
      setLiveData(true)
    }).catch(() => setLiveData(false))
    return () => { cancelled = true }
  }, [])

  const totalGames = rivals.reduce((total, rival) => total + rival.games, 0)
  const totalGameWins = rivals.reduce((total, rival) => total + rival.gameWins, 0)
  const totalMatches = rivals.reduce((total, rival) => total + rival.matches, 0)
  const totalMatchWins = rivals.reduce((total, rival) => total + rival.matchWins, 0)
  const bestRival = [...rivals].sort((first, second) => second.rate - first.rate)[0]
  const closestRival = [...rivals].sort((first, second) => Math.abs(first.gameWins - first.gameLosses) - Math.abs(second.gameWins - second.gameLosses))[0]
  return (
    <main className="paper-shell">
      <nav className="inner-nav"><Logo dark /><button className="icon-label-button" onClick={onBack}><ArrowLeft size={17} /> Back to game</button></nav>
      <section className="stats-wrap">
        <div className="stats-heading">
          <div><div className="eyebrow eyebrow--green"><Trophy size={14} /> Your record</div><h1>Friendly rivalries,<br /><em>properly settled.</em></h1></div>
          <div className="career-card"><span>ALL-TIME GAME WINS</span><strong>{totalGameWins}</strong><small>from {totalGames} games · {totalGames ? Math.round(totalGameWins / totalGames * 100) : 0}%</small></div>
        </div>
        <div className="stat-grid">
          <div className="stat-card accent"><Sparkles size={22} /><span>Match wins</span><b>{totalMatchWins}</b><small>from {totalMatches} series</small></div>
          <div className="stat-card"><Swords size={22} /><span>Closest rival</span><b>{closestRival?.name ?? '—'}</b><small>{closestRival ? `${closestRival.gameWins}–${closestRival.gameLosses} in games` : 'No games yet'}</small></div>
          <div className="stat-card"><Crown size={22} /><span>Best matchup</span><b>{bestRival?.name ?? '—'}</b><small>{bestRival ? `${bestRival.rate}% game win rate` : 'No games yet'}</small></div>
          <div className="stat-card"><RotateCcw size={22} /><span>Series played</span><b>{totalMatches}</b><small>tracked separately from games</small></div>
        </div>
        <section className="rivalry-panel">
          <div className="panel-title"><span><UsersRound size={20} /> Head to head</span><small>{liveData ? 'Live Supabase data' : 'Preview data'}</small></div>
          <div className="rival-table-head"><span>Opponent</span><span>Games</span><span>Matches</span><span>Game win rate</span></div>
          {rivals.map((rival) => (
            <div className="rival-row" key={rival.name}>
              <div><span className="avatar avatar--small" style={{ background: rival.color }}>{rival.name[0]}</span><b>{rival.name}</b></div>
              <span><b>{rival.gameWins}</b> – {rival.gameLosses}</span><span><b>{rival.matchWins}</b> – {rival.matchLosses}</span>
              <div className="rate"><span><i style={{ width: `${rival.rate}%` }} /></span><b>{rival.rate}%</b></div>
            </div>
          ))}
        </section>
        <p className="stats-note"><LockKeyhole size={15} /> Records use case-insensitive player names; no account is required.</p>
      </section>
    </main>
  )
}

export default function App() {
  const [screen, setScreen] = useState<Screen>('home')
  const [handSize, setHandSize] = useState(6)
  const [statsReturn, setStatsReturn] = useState<Exclude<Screen, 'stats'>>('home')
  const openStats = (from: Exclude<Screen, 'stats'>) => {
    setStatsReturn(from)
    setScreen('stats')
  }

  if (screen === 'home') return <Home onCreate={() => setScreen('room')} onStats={() => openStats('home')} />
  if (screen === 'room') return <Room handSize={handSize} setHandSize={setHandSize} onBack={() => setScreen('home')} onStart={() => setScreen('game')} />
  if (screen === 'stats') return <Stats onBack={() => setScreen(statsReturn)} />
  return <Game handSize={handSize} onExit={() => setScreen('room')} onStats={() => openStats('game')} />
}
