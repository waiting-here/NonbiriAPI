# Steady Catch

Open `/games/steady-catch` and guide the pad under the falling
meme cards. Catch a white card for 10 points or a gold one for 20. Dodge
the red cards. A miss breaks your combo but costs no health. Survive
90 seconds with at least one life and 600 points to clear the game.

- **Desktop** — Move with the mouse, the arrow keys or A/D. Press Space
  to activate the shield once you have caught ten cards.
- **Phone** — Drag on the field or hold a direction button. Tap the
  charged shield for four seconds of cover.
- **Take a break** — Open the instructions or browse the 134 entries in
  the meme catalog. The clock pauses. Closing the panel resumes once the
  pause has saved. Your session still expires 30 minutes after you start.

## Tickets, rewards and rankings

The module starts disabled. Administrators configure its ticket and one-time
first-clear reward in **Games**. Both default to zero. Tickets use game credits
first, then general credits. Only the first clear pays game credits. A loss or
abandonment uses the ticket. System cancellation refunds the original wallets.
Accepted games retain their original amounts.

The 7-day and 30-day boards include all normally completed games, use each player's
best score in the window, and break ties by the earlier result. They follow the
shared public-profile preference. First-clear eligibility survives ordinary history
cleanup and follows the account-continuity policy.

Your personal best covers the last 30 days. Restarting an unfinished
game asks for confirmation, abandons the old game without a refund and
charges the current ticket for the new one.

## Runtime and API

The browser renders immediately using the same rules as Go and submits
ordered inputs. The server checks the current revision,
elapsed time and legal movement, simulates the result and settles it in one
transaction. Pausing and reconnecting preserve the last accepted state.
A server restart cancels active and paused sessions, returns the ticket to
the original wallets and awards no clear.

All routes below require a browser session and use the `/api/games/steady-catch` prefix.

| Method and path | Purpose |
| --- | --- |
| `GET /catalog` | Rules and meme entries |
| `POST /sessions` | Start with `{}` and an `Idempotency-Key` |
| `GET /session` | Read or recover the current game |
| `POST /sessions/{id}/controls` | Revisioned input batches, pause, resume or abandonment |
| `GET /leaderboard?window=7d` | Rolling board. Also accepts `30d` |

Control requests carry `revision`, `action`, `until_tick` and `inputs`, with a
64 KiB body limit. On a revision conflict, read the session before continuing.
Use the usual CSRF protection for browser requests.

Account export includes `steadycatch.first_cleared` and the owner's sessions,
simulation seeds and accepted input batches. Completed personal records last
30 days. Account deletion removes them and any live session through the common transaction.
The implementation lives in `internal/game/steadycatch` and
`web/src/user/games/steady-catch`.
