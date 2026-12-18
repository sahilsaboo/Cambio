# Cambio House Rules

This is the living rules specification for this version of Cambio. Game behavior should follow the **Confirmed rules** below. Anything under **Open decisions** must be clarified before it is implemented in the authoritative game engine. All previously open decisions were resolved on 2026-12-17.

## Confirmed rules

### Objective

- Players try to finish the round with the lowest total value among their remaining cards.

### Players and rooms

- A room seats 2 to 6 players.
- Spectators are not supported. Only seated players connect to a room.
- New players may join between games, never mid-game. A player who joins mid-series enters the series with 0 game wins.
- If the host leaves or disconnects, the host role passes to the next connected player clockwise.

### Deck

- Each deck is a standard 52-card deck with no Jokers.
- The host chooses how many decks the game uses, from 1 to 4.
- A game can start only if at least 10 cards remain in the draw pile after dealing every hand and flipping the first discard. Otherwise the host must add a deck or reduce the hand size.
- When the draw pile runs out, the top discard stays face-up and the rest of the discard pile is shuffled to form a new draw pile.

### Starting a round

- A game can be dealt once every player in the room is connected and ready. The host can deal right away.
- When every player is connected and ready and the host could deal, the room deals automatically after a 3-second countdown. Anyone un-readying, leaving, disconnecting, or joining cancels it. A host change to the settings or series length restarts it. While a series decision is pending, nothing is dealt.
- After a game, players can tap **Ready for next game** on the result screen to ready up and return to the room.
- The host chooses the starting number of cards per player.
- The starting number must be even, from 2 to 12. Common choices are 4, 6, 8, and 10.
- Players may have an odd number of cards later in the round as cards are removed or penalties are added.
- There is no pre-game peek. Every starting card remains unknown when play begins.
- After dealing, the top card of the shuffled draw pile is flipped to start the discard pile, so the starting discard is random every game. It cannot be matched and its power never activates. The first player may take it from the discard pile.

### First player

- Game 1 of a room: each player draws a card from a shuffled deck. The highest card goes first, ranked A > K > Q > J > 10 > … > 2. Suits do not matter. Players tied for highest draw again until one wins.
- Every later game: the winner of the previous game goes first. If the previous game had multiple winners, one of them is chosen at random.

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
- A received card (penalty or transfer) sits face-down beside the player's board until placed. It counts toward their score and cannot be targeted.
- Owed and received cards change the boards, so they must be settled before the next turn begins. No player may draw, take the discard, or call Cambio while any card is still owed or waiting to be placed. Matching may continue meanwhile.
- The player who owes the card also cannot match again or tap **Done** until they give it.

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

- **Jack:** Skip the next player's turn. In a 2-player game, the Jack player takes another full turn.
- **Queen:** The player may select two face-down cards belonging to two different players and swap them without viewing either card. One of the two cards may be the player's own.
- **Black King:** The player selects two face-down cards belonging to two different players and privately views both. They may then swap the two cards or leave them in their original positions. One of the two cards may be the player's own.
- **Red King:** No power. It is worth **−1 point**.

### Calling Cambio and ending a round

- Cambio may only be called at the beginning of the caller's turn, instead of drawing a card.
- After Cambio is called, every other player receives exactly one final turn.
- The caller's cards are protected during those final turns: they cannot be viewed, swapped, matched, or otherwise changed.
- The caller is frozen during final turns and cannot attempt any matches.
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
- With 3 or more players, the room plays one shared series: the first player to reach the target wins the match. Head-to-head records are still tracked for every pair of players.
- New rooms start at best of 3. X is an odd number from 1 to 15.
- Every winner of a game gets a game win, including tied winners.
- If two or more players reach the target in the same game, the series goes to a tiebreak among them: it continues until exactly one of them wins a game. That player has reached the target.
- When someone reaches the current target, the host either ends the series or proposes a longer best-of (shortcuts: +2 or +4). Every current player then votes. Any "no" ends the series with the leader as winner; a unanimous "yes" continues with the new length.
- No new game starts while that decision is pending.
- Changing X between games applies to the series in progress and can immediately start a tiebreak or extension decision. An extension applies only to that series; the next series uses the host's chosen X.
- When a series ends, the next game starts a new series.
- Players who join between games enter the series with 0 wins. Players who leave the room, or are removed mid-game, leave the series; their votes are no longer needed. Rejoining later starts again at 0 wins.
- A player removed mid-game is recorded as losing that game, with the score of the hand they held when removed.
- Game records and match records are tracked separately.

### Matching the discard pile

- Whenever a card is played face-up onto the discard pile, all players may attempt to match it using a face-down card they believe has the same rank.
- Matching depends on rank, not suit.
- The matching window remains open until the next player draws a card.
- Matching is open to everyone simultaneously, including players acting out of turn.
- The server must resolve simultaneous attempts atomically. The first valid attempt received by the authoritative server wins.
- There is no fixed limit on the number of valid matches that may be made during a matching window, and one player may match more than once in the same window.
- Every card revealed by a match attempt, correct or incorrect, is shown to all players.
- Matching continues while the current player resolves a power. If a card the power player selected is removed by a match, the power player selects again.
- After the last final turn, the matching window stays open until every connected player taps **Done**. A player who has tapped Done can no longer match. Disconnected players and the Cambio caller count as done automatically. The round is then scored.

#### Correctly matching your own card

- The matching card is placed on the discard pile and removed from the player's board.
- Its position remains empty; the player's other cards do not move.

#### Incorrectly matching your own card

- The incorrectly revealed card returns face-down to its original position.
- The player receives one new face-down penalty card and chooses where to place it.

#### Correctly matching another player's card

- The opponent's matching card is placed on the discard pile and removed from its position.
- The player who made the match gives one of their own face-down cards to that opponent. If the matching player has no cards left, the match still succeeds and nothing is given.
- The transferred card leaves an empty position on the matching player's board.
- The receiving opponent chooses where to place the transferred card.

#### Incorrectly matching another player's card

- The opponent's incorrectly revealed card returns face-down to its original position.
- It is not transferred to the player who attempted the match.
- The player who attempted the match receives one new face-down penalty card and chooses where to place it.

### Disconnects and timing

- There is no turn timer.
- When a disconnected player's turn arrives, the game pauses and the host chooses to:
  - wait for them to reconnect,
  - skip their turns until they reconnect, or
  - remove them from the game.
- If a disconnected player is holding up the table with an owed or unplaced card, the host may resolve it for them: received cards go into the first empty position (or a new position at the end of the shorter row), and a random card from their board is given to the player they owe.
- Skipping a disconnected player's turn forfeits it: a card they drew from the deck is discarded face-up with no power, and a card they took from the discard pile goes back.
- A removed player's cards are placed unseen at the bottom of the draw pile. The removed player loses that game and leaves the current series.
- The host cannot remove the Cambio caller after Cambio is called, or remove a player if fewer than two would remain.

## Open decisions

None at the moment. Add new questions here before implementing them.

## Implementation notes

- Hidden card identities, the deck order, shuffling, move validation, matching races, and scoring must be controlled by the authoritative server rather than a player's browser.
- A card position needs a stable identifier and row/column coordinates. Removing or moving a card must not renumber unrelated positions.
- Matching windows need explicit opening and closing sequence numbers so late or duplicate realtime messages cannot change an already resolved match.
