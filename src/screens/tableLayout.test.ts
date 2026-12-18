import { describe, expect, it } from 'vitest'
import { boardLayout, opponentsInOrder, orientationFor, seatPositions, type BoardOrientation } from './tableText'

describe('boardLayout', () => {
  it('puts an across player’s top-left card at your bottom-right', () => {
    const layout = boardLayout('across', 3)
    expect(layout.cell({ row: 0, column: 0 })).toEqual({ gridRow: 2, gridColumn: 3 })
    expect(layout.cell({ row: 1, column: 2 })).toEqual({ gridRow: 1, gridColumn: 1 })
    expect([layout.columns, layout.rows]).toEqual([3, 2])
  })

  it('turns side players a quarter so their top row faces the center', () => {
    const left = boardLayout('left', 3)
    expect([left.columns, left.rows]).toEqual([2, 3])
    expect(left.cell({ row: 0, column: 0 })).toEqual({ gridRow: 1, gridColumn: 2 })
    const right = boardLayout('right', 3)
    expect(right.cell({ row: 0, column: 0 })).toEqual({ gridRow: 3, gridColumn: 1 })
  })

  it('maps seats to orientations', () => {
    expect(seatPositions(3).map(orientationFor)).toEqual(['left', 'across', 'right'])
    expect(seatPositions(1).map(orientationFor)).toEqual(['across'])
  })
})

/**
 * Physical model: seats around a square table, each player facing the center.
 * A card's spot on the table is fixed; every viewer's screen must show the
 * same arrangement, just seen from their own chair.
 */
describe('cards stay fixed on the table for every viewer', () => {
  type Vec = [number, number]
  // Seat directions for the viewer at the bottom, then clockwise: left, top, right.
  const SEATS: Record<BoardOrientation | 'self', { right: Vec; away: Vec }> = {
    self: { right: [1, 0], away: [0, 1] },
    left: { right: [0, -1], away: [1, 0] },
    across: { right: [-1, 0], away: [0, -1] },
    right: { right: [0, 1], away: [-1, 0] },
  }
  const rotate = ([x, y]: Vec, quarterTurns: number): Vec => {
    let v: Vec = [x, y]
    for (let i = 0; i < ((quarterTurns % 4) + 4) % 4; i += 1) v = [v[1], -v[0]] // clockwise
    return v
  }
  /** Where (row, column) of a board sits on the table, relative to that board, in table coordinates. */
  const onTable = (seat: { right: Vec; away: Vec }, row: number, column: number): Vec => [
    column * seat.right[0] - row * seat.away[0],
    column * seat.right[1] - row * seat.away[1],
  ]

  it('4 players: what each viewer sees of each other board matches the table', () => {
    const players = ['a', 'b', 'c', 'd']
    const seatOf = ['self', 'left', 'across', 'right'] as const // a's view, clockwise
    for (let viewer = 0; viewer < 4; viewer += 1) {
      const opponents = opponentsInOrder(players, players[viewer])
      opponents.forEach((owner, index) => {
        const orientation = orientationFor(seatPositions(3)[index])
        const layout = boardLayout(orientation, 3)
        // The owner's real seat, seen from the viewer's chair: rotate the table so the viewer sits at the bottom.
        const ownerSeat = SEATS[seatOf[players.indexOf(owner)]]
        const turns = -viewer // each step clockwise is a quarter turn of the whole table
        for (const row of [0, 1]) {
          for (const column of [0, 1, 2]) {
            const [x, y] = rotate(onTable(ownerSeat, row, column), turns)
            const cell = layout.cell({ row: row as 0 | 1, column })
            // Screen x grows with table x; screen rows grow as table y falls.
            const [ox, oy] = rotate(onTable(ownerSeat, 0, 0), turns)
            const [cx, cy] = [layout.cell({ row: 0, column: 0 }).gridColumn, layout.cell({ row: 0, column: 0 }).gridRow]
            expect(Math.sign(cell.gridColumn - cx)).toBe(Math.sign(x - ox))
            expect(Math.sign(cell.gridRow - cy)).toBe(Math.sign(oy - y))
          }
        }
      })
    }
  })
})
