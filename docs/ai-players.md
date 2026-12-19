# Game companions

Open Bidding Duel, Turn-based Battle Minigame (Test) or AI Gwent and choose **Free AI companion**. The battle game is called Likes in the API. Each game includes one local opponent. Companion matches are free and have no first-clear rewards, Elo or leaderboard entries. Human matches continue to use their game's own admission and settlement rules.

Finish or abandon the current game before starting another of the same kind. The game retains both seats' locked actions while the service is running. You can leave the page and return on another day. The AI may lock its choice while you think. The server reveals simultaneous choices together. A service restart cancels unfinished games. An execution timeout, invalid move or program failure ends that game and releases the seat.

## Before the first move

Choose the opponent difficulty. You can practise the timing of a high bid
or joker in Bidding. In Likes, pick quick or standard mode and try a
different skill order against the same opponent. Check [memory and
consent](#memory-and-consent) before starting if you plan to use past
matches for practice.

To review your choices, open a finished game in history and step through
the replay. You see what your seat knew at each step. The opponent keeps
the program version it had when the match began.

## Decisions and replay

Both sides use the same seat and phase visibility as human opponents. For Gwent, you can leave the AI faction open or require one. In Likes, you can require a role, harness or particular skills. During setup the AI sees its own constraints, the public rules and authorized history. Once play starts, the server validates each move against the current window before accepting it.

| Game | Program input and output |
| --- | --- |
| Bidding | Revealed rewards, pot, hands remaining and public bids. Decide whether to double your reward with the joker or submit one remaining card. |
| Likes | Quick or standard catalog, visible resources and skills. Choose a legal loadout, then a complete plan with purchases, a main skill, payment and any additional skills in order. |
| Gwent | Faction constraint, public catalog, then your hand, public board and current choices. Choose a deck, initiative, exchange, play, leader, pass or card-effect target as prompted. |

The protocol is `nonbiri.decision/1`. Each request includes the game, mode, rules hash, decision ID, seat, phase, view, action space, recent revealed moves and private match memory. Each reply identifies the same decision and contains one action. Match memory is limited to 8 KiB per program. Two execution slots serve all three games. Each decision has 20 seconds after it starts, including setup and any history reads. Waiting for a slot and waiting for a human use separate states.

History also shows why interrupted games ended. The shipped opponents run
locally. Future model adapters can use the same decision interface.

## Memory and consent

Personalization starts off. You can allow all companions in the same game to use your eligible history, limit it to the same opponent, or turn it off. Separate memory follows the official style and difficulty. Eligible games accumulate during the 30-day retention window. Changing your preference applies to new matches.

Contributing to global history requires separate, explicit consent when a match starts. Only normally completed games against a built-in opponent qualify. Abandoned or cancelled games and games with a technical substitution or failure are excluded. Official companions can read deidentified eligible records and aggregate counts.

The game saves memory and sharing separately. If you change either one
in another tab, review the current choices before you start a new match.
An ongoing match keeps the choices you made when it started.

Each match selects up to 100 personal and 1,000 compatible global records. Overlapping records count once toward the shared 128 MiB uncompressed limit. Your account export includes your preferences, retained games and actions. Account deletion removes these records and their history links.

## Program availability

All three games use the built-in opponent. The global and per-game upload switches are fixed off. The player station hides upload controls. The administrator station shows the switches and the official program controls disabled, with the reason next to them. The companion play setting remains available.

## HTTP

For `bidding`, `likes` and `gwent`, the player base is `/api/games/{game}/companion`. Use the player's authenticated session and the normal station mutation protections.

| Method and suffix | Purpose |
| --- | --- |
| GET (base) | Read `preferences` and the active game or latest retained game. |
| PATCH /preferences | Change one choice and return both current choices. |
| PUT /preferences | Replace both choices, including the sharing flag. |
| POST /matches, GET /matches/{id} | Start a free match or read its current seat view. |
| POST /matches/{id}/actions, POST /matches/{id}/abandon | Submit the current window's action or end the game. |
| GET /history, GET /matches/{id}/replay | Read the player's retained games and replay a step. |
| GET /programs | Read the built-in version and the game's upload availability. |

To change one setting, read `preferences` first. Send exactly one pair to
`PATCH /preferences`, for example
`{"expected_memory":"none","memory":"opponent"}` or
`{"expected_contribute":true,"contribute":false}`. The memory options are
`none`, `opponent` and `shared`. The server accepts the change if that setting
still has the expected value or already has the requested value. The other
setting keeps its current value. Use the full `PUT` only when intentionally
replacing both values, since it skips the comparison.

Send an `Idempotency-Key` on `POST /matches`. Include the player's choices
in the start payload. For example, a Bidding match can start with

```json
{"mode":"standard","program":"official","difficulty":1,"expected_preferences":{"memory":"opponent","contribute":false}}
```

Older clients that omit `expected_preferences` use the saved choices. On HTTP 409
`refresh_required`, read the current choices and ask the player to review
them. After a lost start response, retry the same body with the original
`Idempotency-Key` to recover a match that already started.

For `GET /history`, send `page` and `page_size` (1–100 items, default 20).
Use the returned `page` with `total` and `items`. If older games expired, the
server moves a missing page back to the last available page.

The administrator base is `/admin/api/games/{game}/companion`. GET reports `upload_global_enabled`, `upload_game_enabled` and effective `upload_available`, all `false` in this release, alongside the game's companion settings. POST `/settings` takes `{enabled}` and an `Idempotency-Key` to turn companion play on or off.

Old ticketed challenge sessions and first-clear receipts remain readable under their existing permissions and retention periods. Their opponents and strategy editor are retired.
