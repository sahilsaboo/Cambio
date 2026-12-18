export interface Person {
  name: string
  initial: string
  color: string
}

const AVATAR_COLORS = ['#ec6b45', '#547ea8', '#ac6b8f', '#8f7842', '#4f8a72', '#b4664f']

/** Display info for a seated player. Colors follow seat order so they stay stable through a game. */
export function personFor(player: { name: string }, seatIndex: number): Person {
  return {
    name: player.name,
    initial: player.name.trim().charAt(0).toUpperCase() || '?',
    color: AVATAR_COLORS[seatIndex % AVATAR_COLORS.length],
  }
}
