# Cambio House Rules

This is the living rules specification for this version of Cambio. Game behavior should follow the **Confirmed rules** below. Anything under **Open decisions** must be clarified before it is implemented in the authoritative game engine.

## Confirmed rules

### Objective

- Players try to finish the round with the lowest total value among their remaining cards.

### Starting a round

- The host chooses the starting number of cards per player.
- The starting number must be even. Common choices are 4, 6, 8, and 10.
- Players may have an odd number of cards later in the round as cards are removed or penalties are added.
- There is no pre-game peek. Every starting card remains unknown when play begins.

### Card positions

- Each player's cards are arranged in exactly two rows, such as 2×2, 2×3, 2×4, or 2×5.
- Every card has a fixed position once placed.
- Removing a card leaves an empty position. The other cards do not shift to fill it.
- For example, removing the top-right card from this board:

  ```text
  X X
  X X
  ```

  produces:

  ```text
  X O
  X X
  ```

  Here, `X` is a face-down card and `O` is an empty position.
- When a player receives a penalty card, that player chooses where it is placed.
- When a player receives a card transferred by another player, the receiving player chooses where it is placed.
- A received card may occupy an existing empty position or create a new position at the end of either row.

### Drawing and replacing

- On a turn, a player may draw the top card from the face-down draw pile.
- A card drawn from the draw pile may replace one of the player's cards, or it may be immediately discarded.
- The replaced card is placed face-up on the discard pile.
- A card taken from the discard pile must replace one of the player's cards; it cannot be immediately discarded again.

### When powers activate

- A card's power activates only when that card is drawn from the draw pile and immediately discarded face-up.
- A power does not activate when the card is revealed because it was replaced by another card.
- Using a power is optional when the power itself describes an optional action.

### Number-card powers

- **7 or 8:** Privately view one of your own cards.
- **9 or 10:** Privately view one card belonging to another player.

### Face-card powers and values

- **Jack:** Skip the next player's turn.
- **Queen:** The player may select two face-down cards belonging to two different players and swap them without viewing either card.
- **Black King:** The player selects two face-down cards belonging to two different players and privately views both. They may then swap the two cards or leave them in their original positions.
- **Red King:** No power. It is worth **−1 point**.

### Calling Cambio and ending a round

- Cambio may only be called at the beginning of the caller's turn, instead of drawing a card.
- After Cambio is called, every other player receives exactly one final turn.
- The caller's cards are protected during those final turns: they cannot be viewed, swapped, matched, or otherwise changed.
- Having no cards does not end the round immediately. When a player with no cards next receives their turn, they automatically call Cambio.
- The Cambio caller must finish with the unique lowest score to win the game.
- If one or more other players tie the caller's score, the caller does not win; every other player tied with the caller receives a game win.
- If the caller is not among the lowest-scoring players, every player tied for the actual lowest score receives a game win.

### Scoring

- Ace scores 1.
- Cards 2 through 10 score their face value.
- Jack scores 11.
- Queen scores 12.
- Black Kings score 13.
- Red Kings score −1.
- Jokers are not used.
- One round is one game.

### Match series

- A match is a configurable best-of-X series of games.
- The first player to reach `ceil(X / 2)` game wins wins the match.
- The host may change X between games.
- When someone reaches the current target, the players are offered an extension. The match continues only if both players agree.
- Game records and match records are tracked separately.

### Matching the discard pile

- Whenever a card is played face-up onto the discard pile, all players may attempt to match it using a face-down card they believe has the same rank.
- Matching depends on rank, not suit.
- The matching window remains open until the next player draws a card.
- Matching is open to everyone simultaneously, including players acting out of turn.
- The server must resolve simultaneous attempts atomically. The first valid attempt received by the authoritative server wins.
- There is no fixed limit on the number of valid matches that may be made during a matching window.

#### Correctly matching your own card

- The matching card is placed on the discard pile and removed from the player's board.
- Its position remains empty; the player's other cards do not move.

#### Incorrectly matching your own card

- The incorrectly revealed card returns face-down to its original position.
- The player receives one new face-down penalty card and chooses where to place it.

#### Correctly matching another player's card

- The opponent's matching card is placed on the discard pile and removed from its position.
- The player who made the match gives one of their own face-down cards to that opponent.
- The transferred card leaves an empty position on the matching player's board.
- The receiving opponent chooses where to place the transferred card.

#### Incorrectly matching another player's card

- The opponent's incorrectly revealed card returns face-down to its original position.
- It is not transferred to the player who attempted the match.
- The player who attempted the match receives one new face-down penalty card and chooses where to place it.

## Open decisions

These rules have not yet been confirmed:

- Deck composition and when multiple decks are required for large hands or player counts.
- The maximum player count and whether spectators are supported.
- Disconnect, inactivity, and turn-timer behavior.

## Implementation notes

- Hidden card identities, the deck order, shuffling, move validation, matching races, and scoring must be controlled by the authoritative server rather than a player's browser.
- A card position needs a stable identifier and row/column coordinates. Removing or moving a card must not renumber unrelated positions.
- Matching windows need explicit opening and closing sequence numbers so late or duplicate realtime messages cannot change an already resolved match.
