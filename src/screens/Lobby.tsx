import { useEffect, useState } from 'react'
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
import { MAX_DECKS, MAX_PLAYERS, MIN_PLAYERS, type GameConfig } from '../../shared/engine/types'
import type { RoomSnapshot } from '../../shared/protocol'
import { inviteUrl } from '../net/config'
import { CommandError, useRoom } from '../net/useRoom'
import { Avatar, Logo } from '../ui/common'
import { personFor } from '../ui/person'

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
  const { status, statusMessage, playerId, snapshot, send } = useRoom(roomCode, playerName)
  const [copied, setCopied] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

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

  const me = snapshot.players.find((player) => player.id === playerId)
  const host = snapshot.players.find((player) => player.id === snapshot.hostPlayerId)
  const isHost = snapshot.hostPlayerId === playerId
  const inGame = snapshot.phase === 'playing'
  const startProblem = startBlocker(snapshot)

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

        {inGame && (
          <div className="panel game-pending-panel">
            <Sparkles size={18} />
            <div>
              <b>Game {snapshot.gameNumber} is underway</b>
              <span>The live table view is the next build step. The server is running this game now.</span>
            </div>
          </div>
        )}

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
              <span>{isHost ? startProblem ?? 'Everyone is ready.' : startProblem ?? `Waiting for ${host?.name ?? 'the host'} to deal.`}</span>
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

/** The first reason the host cannot start yet, or null. Mirrors the server's checks. */
function startBlocker(snapshot: RoomSnapshot): string | null {
  const { players, settings } = snapshot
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
  const nameOf = (id: string) => snapshot.players.find((player) => player.id === id)?.name ?? 'A former player'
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
