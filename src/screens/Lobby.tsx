import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  CircleHelp,
  Clock3,
  Copy,
  Crown,
  EyeOff,
  Layers,
  Link,
  ShieldCheck,
  Sparkles,
  Trophy,
  UserRoundPlus,
  UsersRound,
  WifiOff,
  X,
} from 'lucide-react'
import { drawPileAfterDeal, minimumDeckCount, validateGameConfig } from '../../shared/engine/setup'
import { MAX_BEST_OF, MIN_BEST_OF, winsNeeded } from '../../shared/engine/series'
import { MAX_DECKS, MAX_PLAYERS, MIN_PLAYERS, type GameConfig } from '../../shared/engine/types'
import { AUTO_START_DELAY_MS, type RoomEvent, type RoomSnapshot } from '../../shared/protocol'
import { inviteUrl } from '../net/config'
import { CommandError, useRoom, type CommandInput } from '../net/useRoom'
import { Avatar, Logo } from '../ui/common'
import { personFor } from '../ui/person'
import { Table } from './Table'
import { belongsInLog, describeEvent, revealKey, slotsTouched, type Reveal } from './tableText'
import { usePowerMarks } from './usePowerMarks'

const PEEK_REVEAL_MS = 5000
const MATCH_REVEAL_MS = 2500
const MESSAGE_MS = 3500
const ACTIVITY_LINES = 4

type TableMessage = { id: number; text?: string; events?: RoomEvent[] }

export function Lobby({
  roomCode,
  playerName,
  onExit,
}: {
  roomCode: string
  playerName: string
  /** Called when the player leaves, is removed, or cannot join. A message is shown on the home screen. */
  onExit: (message: string | null, reopenJoin: boolean) => void
}) {
  const [reveals, setReveals] = useState<Record<string, Reveal>>({})
  const [message, setMessage] = useState<TableMessage | null>(null)
  const [recentEvents, setRecentEvents] = useState<RoomEvent[]>([])
  const messageCounter = useRef(0)
  const powerMarks = usePowerMarks()
  const handlePowerEvents = powerMarks.handleEvents

  const showMessage = useCallback((next: Omit<TableMessage, 'id'>) => {
    messageCounter.current += 1
    const id = messageCounter.current
    setMessage({ id, ...next })
    window.setTimeout(() => setMessage((current) => (current?.id === id ? null : current)), MESSAGE_MS)
  }, [])

  // Private peeks and public match attempts flip a card face-up briefly; later board changes clear stale reveals.
  const onEvents = useCallback((events: RoomEvent[]) => {
    setReveals((current) => {
      const next = { ...current }
      for (const event of events) {
        for (const ref of slotsTouched(event)) delete next[revealKey(ref)]
        if (event.type === 'peek-result' || (event.type === 'match-attempted' && !event.correct)) {
          const key = revealKey(event.target)
          const reveal: Reveal = { card: event.card, kind: event.type === 'peek-result' ? 'peek' : 'match' }
          next[key] = reveal
          window.setTimeout(() => setReveals((latest) => {
            if (latest[key] !== reveal) return latest
            const trimmed = { ...latest }
            delete trimmed[key]
            return trimmed
          }), event.type === 'peek-result' ? PEEK_REVEAL_MS : MATCH_REVEAL_MS)
        }
      }
      return next
    })
    handlePowerEvents(events)
    setRecentEvents((current) => [...current, ...events.filter(belongsInLog)].slice(-40))
    showMessage({ events })
  }, [showMessage, handlePowerEvents])

  const { status, statusMessage, playerId, snapshot, send } = useRoom(roomCode, playerName, onEvents)
  const [copied, setCopied] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [dismissedResultFor, setDismissedResultFor] = useState(0)

  useEffect(() => {
    if (status === 'failed') onExit(statusMessage, true)
    if (status === 'removed') onExit(statusMessage, false)
  }, [status, statusMessage, onExit])

  const run = async (command: Parameters<typeof send>[0]) => {
    setActionError(null)
    try {
      await send(command)
    } catch (error) {
      setActionError(error instanceof CommandError ? error.message : 'Something went wrong.')
    }
  }

  /** Table actions: errors appear in the table's message line instead of the lobby. */
  const runOnTable = (command: CommandInput) => {
    send(command).catch((error: unknown) => {
      showMessage({ text: error instanceof CommandError ? error.message : 'Something went wrong.' })
    })
  }

  const copyInvite = () => {
    navigator.clipboard?.writeText(inviteUrl(roomCode))
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  const leave = async () => {
    if (snapshot?.phase !== 'playing') {
      try {
        await send({ type: 'room.leave' })
      } catch {
        // Leaving locally is fine even if the server could not be told.
      }
    }
    onExit(null, false)
  }

  if (!snapshot || !playerId) {
    return (
      <main className="paper-shell">
        <nav className="inner-nav"><Logo dark /></nav>
        <section className="room-wrap lobby-loading">
          <p>{status === 'reconnecting' ? statusMessage ?? 'Reconnecting…' : `Joining room ${roomCode}…`}</p>
          <button className="icon-label-button" onClick={() => onExit(null, false)}><ArrowLeft size={17} /> Back</button>
        </section>
      </main>
    )
  }

  const showTable = Boolean(snapshot.game) && (
    snapshot.phase === 'playing' || (snapshot.phase === 'round-ended' && dismissedResultFor !== snapshot.gameNumber)
  )
  if (showTable) {
    const nameOf = (id: string) => snapshot.names[id] ?? 'Someone'
    const text = message?.text ?? message?.events
      ?.map((event) => describeEvent(event, nameOf, playerId))
      .filter((line): line is string => Boolean(line))
      .at(-1) ?? null
    return (
      <Table
        snapshot={snapshot}
        playerId={playerId}
        reveals={reveals}
        powerMarks={powerMarks.marks}
        powerGlows={powerMarks.glows}
        message={text}
        activity={recentEvents
          .map((event) => describeEvent(event, nameOf, playerId))
          .filter((line): line is string => Boolean(line))
          .slice(-ACTIVITY_LINES)}
        connectionProblem={status === 'open' ? null : statusMessage ?? 'Reconnecting…'}
        run={runOnTable}
        onLeave={() => onExit(null, false)}
        onDismissResult={() => setDismissedResultFor(snapshot.gameNumber)}
        onReadyForNext={() => {
          setDismissedResultFor(snapshot.gameNumber)
          void run({ type: 'room.set-ready', ready: true })
        }}
      />
    )
  }

  const me = snapshot.players.find((player) => player.id === playerId)
  const host = snapshot.players.find((player) => player.id === snapshot.hostPlayerId)
  const isHost = snapshot.hostPlayerId === playerId
  const inGame = snapshot.phase === 'playing'
  const startProblem = startBlocker(snapshot, playerId)

  const updateSettings = (settings: GameConfig) => run({ type: 'room.update-settings', settings })

  return (
    <main className="paper-shell">
      <nav className="inner-nav">
        <Logo dark />
        <button className="icon-label-button" onClick={leave}><ArrowLeft size={17} /> Leave room</button>
      </nav>

      <section className="room-wrap">
        {status !== 'open' && (
          <div className="connection-banner"><WifiOff size={16} /> {statusMessage ?? 'Reconnecting…'}</div>
        )}

        {/* Repeated at the top: players returning from a game land above the footer. */}
        {snapshot.autoStartAt !== null && (
          <div className="connection-banner deal-banner"><Sparkles size={16} /> <DealCountdown key={snapshot.autoStartAt} at={snapshot.autoStartAt} /></div>
        )}

        <header className="room-header">
          <div>
            <div className="eyebrow eyebrow--green"><span>●</span> Private room</div>
            <h1>{host ? `${host.name}’s table` : 'Cambio table'}</h1>
            <p>{inGame ? 'A game is in progress.' : 'Get everyone in, choose your rules, then deal.'}</p>
          </div>
          <div className="room-code">
            <span>ROOM CODE</span>
            <b>{roomCode}</b>
            <button onClick={copyInvite} aria-label="Copy invite link">{copied ? <Check size={18} /> : <Copy size={18} />}</button>
          </div>
        </header>

        {snapshot.phase === 'round-ended' && snapshot.game?.result && <LastGame snapshot={snapshot} />}

        <SeriesPanel snapshot={snapshot} playerId={playerId} isHost={isHost} run={run} />

        <div className="room-grid">
          <section className="panel players-panel">
            <div className="panel-title">
              <span><UsersRound size={20} /> Players</span>
              <small>{snapshot.players.length} / {MAX_PLAYERS}</small>
            </div>
            <div className="player-list">
              {snapshot.players.map((player, index) => {
                const isPlayerHost = player.id === snapshot.hostPlayerId
                const statusText = !player.connected ? 'Offline' : inGame ? 'In game' : player.ready ? 'Ready' : 'Not ready'
                return (
                  <div className={`player-row ${player.connected ? '' : 'player-row--offline'}`} key={player.id}>
                    <Avatar person={personFor(player, index)} />
                    <div>
                      <b>{player.name}{player.id === playerId ? ' (you)' : ''}</b>
                      <span>{isPlayerHost ? `Host · ${statusText}` : statusText}</span>
                    </div>
                    {isPlayerHost && <Crown className="host-crown" size={18} aria-label="Host" />}
                    {!inGame && player.ready && <span className="ready-check" aria-label="Ready"><Check size={14} /></span>}
                    {isHost && !inGame && player.id !== playerId && (
                      <button
                        className="remove-player"
                        aria-label={`Remove ${player.name}`}
                        title={`Remove ${player.name}`}
                        onClick={() => run({ type: 'room.remove-player', playerId: player.id })}
                      >
                        <X size={15} />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
            {snapshot.players.length < MAX_PLAYERS && (
              <button className="invite-button" onClick={copyInvite}>
                <UserRoundPlus size={18} /> {copied ? 'Invite link copied' : 'Copy invite link'} <Link size={15} />
              </button>
            )}
          </section>

          <section className="panel rules-panel">
            <div className="panel-title">
              <span><Layers size={20} /> House rules</span>
              <small>{isHost ? 'Host sets these' : `Set by ${host?.name ?? 'the host'}`}</small>
            </div>

            <div className="rule-control">
              <label>Starting cards <span>Cards dealt face-down to each player</span></label>
              <div className="segmented">
                {[4, 6, 8, 10].map((size) => (
                  <button
                    className={snapshot.settings.handSize === size ? 'active' : ''}
                    key={size}
                    disabled={!isHost || inGame}
                    onClick={() => updateSettings({ ...snapshot.settings, handSize: size })}
                  >
                    {size}
                  </button>
                ))}
              </div>
              <label className="custom-count">
                <span>Other even starting amount</span>
                <select
                  aria-label="Starting card count"
                  value={snapshot.settings.handSize}
                  disabled={!isHost || inGame}
                  onChange={(event) => updateSettings({ ...snapshot.settings, handSize: Number(event.target.value) })}
                >
                  {[2, 4, 6, 8, 10, 12].map((size) => <option key={size} value={size}>{size} cards</option>)}
                </select>
              </label>
            </div>

            <div className="rule-control">
              <label>Decks <span>{deckHint(snapshot)}</span></label>
              <div className="segmented">
                {Array.from({ length: MAX_DECKS }, (_, index) => index + 1).map((count) => (
                  <button
                    className={snapshot.settings.deckCount === count ? 'active' : ''}
                    key={count}
                    disabled={!isHost || inGame}
                    onClick={() => updateSettings({ ...snapshot.settings, deckCount: count })}
                  >
                    {count}
                  </button>
                ))}
              </div>
            </div>

            <SeriesLengthControl snapshot={snapshot} isHost={isHost} onChange={(bestOf) => run({ type: 'series.set-best-of', bestOf })} />

            <div className="rule-line">
              <span className="rule-icon"><EyeOff size={19} /></span>
              <div><b>Pre-game peek</b><span>No one sees their cards before play begins</span></div>
              <span className="off-pill">OFF</span>
            </div>
            <div className="rule-line">
              <span className="rule-icon"><Clock3 size={19} /></span>
              <div><b>Turn timer</b><span>No timer. The host handles anyone who drops out</span></div>
              <span className="off-pill">OFF</span>
            </div>
            <button className="advanced-button" onClick={() => setAdvanced(!advanced)}>Card powers & scoring <ChevronRight className={advanced ? 'rotate' : ''} size={17} /></button>
            {advanced && (
              <div className="advanced-copy">
                <CircleHelp size={16} /> 7/8 peek at your card; 9/10 peek at another player; J skips; Q blind-swaps; black K looks then swaps. Red Kings score −1.
              </div>
            )}
          </section>
        </div>

        {actionError && <div className="dialog-error lobby-error" role="alert">{actionError}</div>}

        {!inGame && (
          <div className="room-footer">
            <div>
              <ShieldCheck size={18} />
              {snapshot.autoStartAt !== null
                ? <DealCountdown key={snapshot.autoStartAt} at={snapshot.autoStartAt} />
                : <span>{isHost ? startProblem ?? 'Everyone is ready.' : startProblem ?? `Waiting for ${host?.name ?? 'the host'} to deal.`}</span>}
            </div>
            <div className="room-footer-actions">
              <button
                className={`button button--large ${me?.ready ? 'button--ghost' : 'button--coral'}`}
                onClick={() => run({ type: 'room.set-ready', ready: !me?.ready })}
              >
                {me?.ready ? 'Not ready' : 'I’m ready'}
              </button>
              {isHost && (
                <button
                  className="button button--green button--large"
                  disabled={Boolean(startProblem)}
                  onClick={() => run({ type: 'room.start-game' })}
                >
                  Deal {snapshot.settings.handSize} cards <Sparkles size={17} />
                </button>
              )}
            </div>
          </div>
        )}
      </section>
    </main>
  )
}

/**
 * The server's auto-deal countdown. Keyed by the deal time, so a restarted
 * countdown remounts. Capped at the full delay in case this device's clock runs behind the server's.
 */
function DealCountdown({ at }: { at: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 200)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.min(AUTO_START_DELAY_MS / 1000, Math.ceil((at - now) / 1000))
  return <span className="deal-countdown" role="status">{seconds > 0 ? `Everyone is ready. Dealing in ${seconds}…` : 'Dealing…'}</span>
}

/** The first reason the host cannot start yet, or null. Mirrors the server's checks. */
function startBlocker(snapshot: RoomSnapshot, playerId: string): string | null {
  const { players, settings, series } = snapshot
  if (series?.status === 'extension-pending') {
    // Name who has to act: a generic "settle the series" left players readied up and stuck.
    const who = (id: string) => ({ name: id === playerId ? 'you' : nameIn(snapshot)(id) })
    const proposed = series.extension?.proposedBestOf
    if (!proposed) {
      return snapshot.hostPlayerId === playerId
        ? 'Someone reached the series target. Extend or end the series above.'
        : `Someone reached the series target. Waiting for ${who(snapshot.hostPlayerId).name} to extend or end the series.`
    }
    const voters = series.standings.map((standing) => standing.playerId).filter((id) => !(id in series.extension!.votes))
    return `Waiting for ${names(voters.map(who))} to vote on extending to best of ${proposed}.`
  }
  if (players.length < MIN_PLAYERS) return `Waiting for at least ${MIN_PLAYERS} players. Share the code ${snapshot.roomCode}.`
  const offline = players.filter((player) => !player.connected)
  if (offline.length > 0) return `${names(offline)} ${offline.length === 1 ? 'is' : 'are'} offline.`
  const notReady = players.filter((player) => !player.ready)
  if (notReady.length > 0) return `Waiting for ${names(notReady)} to tap ready.`
  return validateGameConfig(players.length, settings)
}

function deckHint(snapshot: RoomSnapshot): string {
  const players = Math.max(snapshot.players.length, MIN_PLAYERS)
  const left = drawPileAfterDeal(players, snapshot.settings)
  const needed = minimumDeckCount(players, snapshot.settings.handSize)
  if (needed && needed > snapshot.settings.deckCount) return `Not enough cards. Use at least ${needed} decks.`
  return `${left} cards left to draw after dealing`
}

function names(players: { name: string }[]): string {
  const list = players.map((player) => player.name)
  return list.length <= 2 ? list.join(' and ') : `${list.slice(0, -1).join(', ')}, and ${list.at(-1)}`
}

function LastGame({ snapshot }: { snapshot: RoomSnapshot }) {
  const result = snapshot.game!.result!
  const nameOf = nameIn(snapshot)
  const standings = [...result.score.standings].sort((a, b) => a.score - b.score)
  return (
    <div className="panel last-game-panel">
      <div className="panel-title">
        <span><Trophy size={20} /> Game {snapshot.gameNumber} result</span>
        <small>{result.score.callerOutcome === 'won' ? `${nameOf(result.score.callerId)} called it` : `${nameOf(result.score.callerId)} called Cambio and lost`}</small>
      </div>
      <ol className="last-game-standings">
        {standings.map((standing) => (
          <li key={standing.playerId} className={result.score.winnerIds.includes(standing.playerId) ? 'winner' : ''}>
            <span>{nameOf(standing.playerId)}</span>
            <b>{standing.score}</b>
          </li>
        ))}
      </ol>
      <p>
        Ready up for game {snapshot.gameNumber + 1}.{' '}
        {result.score.winnerIds.length === 1
          ? `${nameOf(result.score.winnerIds[0])} goes first.`
          : `One of ${names(result.score.winnerIds.map((id) => ({ name: nameOf(id) })))}, picked at random, goes first.`}
      </p>
    </div>
  )
}

const nameIn = (snapshot: RoomSnapshot) => (id: string) => snapshot.names[id] ?? 'A former player'

/** Best-of selector. Changes apply to the series in progress, or to the next series once one ends. */
function SeriesLengthControl({ snapshot, isHost, onChange }: { snapshot: RoomSnapshot; isHost: boolean; onChange: (bestOf: number) => void }) {
  const series = snapshot.series
  const inPlay = series && (series.status === 'active' || series.status === 'tiebreak')
  const current = inPlay ? series.bestOf : snapshot.bestOf
  const locked = !isHost || snapshot.phase === 'playing' || series?.status === 'extension-pending'
  const options = Array.from({ length: (MAX_BEST_OF - MIN_BEST_OF) / 2 + 1 }, (_, index) => MIN_BEST_OF + index * 2)
  return (
    <div className="rule-control">
      <label>
        Series length
        <span>Best of {current} · first to {winsNeeded(current)} game win{winsNeeded(current) > 1 ? 's' : ''}{inPlay ? ' · changes apply to this series' : ''}</span>
      </label>
      <div className="segmented">
        {[1, 3, 5, 7].map((bestOf) => (
          <button key={bestOf} className={current === bestOf ? 'active' : ''} disabled={locked} onClick={() => onChange(bestOf)}>
            {bestOf === 1 ? 'Single' : `Bo${bestOf}`}
          </button>
        ))}
      </div>
      <label className="custom-count">
        <span>Longer series</span>
        <select aria-label="Series length" value={current} disabled={locked} onChange={(event) => onChange(Number(event.target.value))}>
          {options.map((bestOf) => <option key={bestOf} value={bestOf}>Best of {bestOf}</option>)}
        </select>
      </label>
    </div>
  )
}

/** Standings and the decisions a series needs between games. */
function SeriesPanel({
  snapshot,
  playerId,
  isHost,
  run,
}: {
  snapshot: RoomSnapshot
  playerId: string
  isHost: boolean
  run: (command: CommandInput) => void
}) {
  const series = snapshot.series
  if (!series) return null
  const nameOf = nameIn(snapshot)
  const who = (id: string) => (id === playerId ? 'You' : nameOf(id))
  const leader = series.leaderIds[0]
  const standings = [...series.standings].sort((a, b) => b.wins - a.wins)
  const extension = series.extension
  const myVote = extension?.votes[playerId]
  const inSeries = series.standings.some((standing) => standing.playerId === playerId)
  const extensionOptions = [series.bestOf + 2, series.bestOf + 4].filter((bestOf) => bestOf <= MAX_BEST_OF)

  let headline: string
  let detail: string
  if (series.status === 'complete') {
    headline = `${who(series.winnerId!)} won series ${series.number}`
    detail = `The next game starts a new best of ${snapshot.bestOf}.`
  } else if (series.status === 'tiebreak') {
    headline = `Tiebreak: ${series.leaderIds.map(who).join(' and ')}`
    detail = `Tied at ${series.targetWins}. The series goes to whichever of them wins a game outright.`
  } else if (series.status === 'extension-pending') {
    headline = `${who(leader)} reached ${series.targetWins} win${series.targetWins > 1 ? 's' : ''}`
    const waitingOn = series.standings.map((standing) => standing.playerId).filter((id) => extension && !(id in extension.votes))
    detail = extension?.proposedBestOf
      ? `Extend to best of ${extension.proposedBestOf}? It continues only if everyone says yes.${
        myVote !== undefined && waitingOn.length ? ` Waiting for ${names(waitingOn.map((id) => ({ name: nameOf(id) })))}.` : ''}`
      : isHost ? 'Extend the series, or end it here?' : `Waiting for ${nameOf(snapshot.hostPlayerId)} to extend or end the series.`
  } else {
    headline = `Series ${series.number} · best of ${series.bestOf}`
    detail = `First to ${series.targetWins} game win${series.targetWins > 1 ? 's' : ''} takes the series.`
  }

  return (
    <div className="panel last-game-panel series-panel">
      <div className="panel-title">
        <span><Trophy size={20} /> {headline}</span>
        <small>{series.gamesPlayed} game{series.gamesPlayed === 1 ? '' : 's'} played</small>
      </div>
      <ol className="last-game-standings">
        {standings.map((standing) => (
          <li key={standing.playerId} className={standing.playerId === series.winnerId || series.leaderIds.includes(standing.playerId) ? 'winner' : ''}>
            <span>{who(standing.playerId)}{extension?.proposedBestOf && standing.playerId in extension.votes ? (extension.votes[standing.playerId] ? ' · yes' : ' · no') : ''}</span>
            <b>{standing.wins}</b>
          </li>
        ))}
      </ol>
      <p>{detail}</p>

      {series.status === 'extension-pending' && !extension?.proposedBestOf && isHost && (
        <div className="series-actions">
          {extensionOptions.map((bestOf) => (
            <button key={bestOf} className="button button--green" onClick={() => run({ type: 'series.propose-extension', bestOf })}>
              Extend to best of {bestOf}
            </button>
          ))}
          <button className="button button--ghost" onClick={() => run({ type: 'series.end' })}>End series</button>
        </div>
      )}

      {series.status === 'extension-pending' && extension?.proposedBestOf && inSeries && myVote === undefined && (
        <div className="series-actions">
          <button className="button button--green" onClick={() => run({ type: 'series.vote', accept: true })}>Yes, keep playing</button>
          <button className="button button--ghost" onClick={() => run({ type: 'series.vote', accept: false })}>No, end it</button>
        </div>
      )}

      <p className="series-saving">
        {!snapshot.tracking.enabled
          ? 'Stats saving is off on this server.'
          : snapshot.tracking.pendingWrites > 0 ? 'Saving results to stats…' : 'Results are saved to everyone’s stats.'}
      </p>
    </div>
  )
}
