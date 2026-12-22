# Design and run a Fat Fish event

**Before upgrading from v1.6.0 or earlier, back up the database and export any levels you want to keep.**
[Schema 65 clears Fat Fish data](database-upgrades.md#fat-fish-data-loss-in-schema-65),
including drafts, published versions, periods, playtest results, challenges and
progress. An exported level preserves the design. Rebuild the event and
verify each version again before opening it.

## Try a level without opening an event

Sign in to the administrator station and choose **Limited-time activities →
Fat Fish → Levels and versions**. The editor is available to the administrator
only. Start with a new draft or select **Examples** and load one of the eight
designs into the editor. Loading an example changes the current draft. Use
**Undo** to return to your previous work.

| Action | What it does | What counts toward publishing |
| --- | --- | --- |
| **Local preview** | Runs a playable layout in the browser. Pause, step a frame at a time, change speed or show trails. Restart to repeat the same turns, or choose **New turn pattern**. | Nothing is sent for verification. You can preview before naming or saving the level. |
| **Save draft** | Updates your editable library copy. | This does not change any existing version. |
| **Playtest this level** | Checks and saves this draft, fixes a version and prepares a free playtest. Start when ready. The browser submits the result automatically. | A verified clear with at least one star qualifies that specific version. |
| **Publish version** | Makes a version from the saved draft. Use **Versions and results** to check or playtest it. | A period still needs a passing playtest for each version it uses. |

Neither preview nor playtesting spends credits, pays rewards or enters the
rankings. Publishing a version alone opens no activity. An edit to gameplay
requires a new version and a fresh verified clear to use it in an event.

## Build a route to the rice

In **Expand editor**, the map and tools have more room. Use **Select object**
to reach a piece hidden behind another one. The workbench outside the field
is part of the same space. A movable tool can start on the bench or inside the
scene.

1. **Place the school.** Choose a heading, set **Fish per tap** and tap open
   space to lay out a row. At 0° a fish faces right. Angles increase clockwise. A red preview means that placement needs adjusting.
   Choose **Done placing** or press Escape when you finish.
2. **Set the targets.** Check how many fish each bowl must receive and how
   many it can hold. The first star requires both the total and every bowl
   minimum. Use **Suggest star targets** as a starting point.
3. **Add objects.** Choose an object for a free spot, drag it onto the map
   or use **Place on map**. Drag a corner to resize and the round handle to
   rotate. Hold Shift while resizing to keep proportions. Turn off **Snap**
   for finer adjustments. Edit a number and press Enter or leave the field
   to finish one undo step.
4. **Connect gates.** Select a gate and choose **Add and link a switch** or
   start from a switch and add a linked gate. Check the highlighted connections
   and whether one or all switches are needed. An unlinked gate stays in its
   initial state.
5. **Test the path.** Check that a player can move the tools in time. A fish
   can pass a full bowl. A single arrow changes its heading on entry. A stream
   of arrows keeps pushing it and can hold it at an obstacle.

| With the canvas focused | Action |
| --- | --- |
| Arrow keys | Move 8 pixels with snapping or 5 without. Hold Shift for 1 pixel. |
| R, Ctrl or Command + D | Rotate or duplicate the selection. |
| Delete or Backspace | Remove the selected object. In vertex mode this only removes the selected vertex. |
| Ctrl or Command + Z, add Shift to redo | Undo or redo an edit. |
| Ctrl + wheel, Space + drag | Zoom near the pointer or pan. Use **Fit screen** to return to the whole workspace. |
| Escape | Cancel the current gesture or placement and clear the selection. |

On a phone, swipe the tool tray or choose **All 12 pieces** to see every
object and tool. **Show less** restores the single row and keeps your
selection. On the map, drag a piece with one finger, pan empty space or pinch
with two fingers to zoom. Use a desktop for editing vertices, outer contours and holes.
Finish or cancel a contour before saving. Select a reported problem beside the
save controls to find its object or field.

## Save and reuse designs

Choose **File → Save as new level** to make an independent draft from an
existing level. The original and its published versions keep their results.

If another tab saved first, check the latest layout and description. Use
**Combine edits for review** when the title, description and layout changes
are compatible. Check the combined draft and save it yourself. If both tabs
changed the layout, save yours as a new level or load the latest draft.
**Undo** recovers your edits after loading the latest draft.

Use **File** to import, export, check or delete a level. A JSON file may
contain a level or an exported draft with its title and description.
The file limit is 256 KiB. Older rule versions remain identifiable until you
choose **Convert to new draft**. Workshop 0.6 imports need individual fish
placements. Review the converted shapes and targets before saving.

If a response is lost, keep the editor open and retry the same operation.
Deleting a library entry keeps versions already in use, existing plays and
scores. It prevents selecting those versions for new nodes or playtests.

## Assemble a period

1. In **Periods and nodes**, create a draft period, set its opening hours and
   save it. Give players a starting node with no prerequisites.
2. Choose a published level version for each node. Check the preview and
   verified stars, then fill in the player-facing title and hint. Set the
   one-time unlock cost, ticket per run, first-clear reward and star rewards
   separately. All use General credits. Zero means free or no reward.
3. Choose **Link stages**. Tap the prerequisite, then the stage it unlocks.
   Either tap can use the map or the numbered list. Tap the first stage
   again to cancel. On a wide map you can also drag from a connection dot.
   Save the target node to apply its prerequisites. Combine all or any of
   the conditions. You can require a particular clear, a star rating, a
   distinct-stage count or a total star count. A hidden stage reveals its
   details when the player qualifies.
4. Drag blank space to pan. Move a node to save its position or use
   **Preview tidy layout** and review the result before saving. **Undo layout
   change** restores the previous positions. These controls leave prices
   and requirements unchanged. Stage numbers follow the sorted list.
5. Run **Preview publishing checks**. For an unreachable stage, check the
   path from a starting node. For a missing result, follow the playtest
   action to the required version, clear it and run the checks again.
6. Publish the period only when ready. Check **Activity availability** and the
   period together. The challenge window is their overlap. Check visibility,
   pauses and whether closed periods should remain public.

## What players see

Players can browse the map or search a long list, follow a prerequisite to its
stage and inspect costs and rewards before committing. Unlocking costs at most
once per stage in the period. Preparation is free. Starting charges the ticket.
The three-second countdown and the clock follow server time.

Drag a piece by its gold grip or select one, choose **Tap to place** and tap
its destination. Enlarge the field and drag empty space to pan. With the board
focused, press N to cycle pieces, use arrows to move 10 pixels or Shift + arrows
for 2 pixels, and use Delete or Backspace to return a piece to the bench.

Keep the original tab open. Minimizing, opening help or switching away during
a real run leaves the clock running. If interrupted, return to the same tab.
A second tab cannot continue the moves. Abandoning a started run forfeits the
ticket. When the goal is met, finish early or try for more stars. **Submit for
verification** before the deadline. The receipt shows the verified result,
ticket, any refund and rewards. A three-star clear also earns any outstanding
lower-tier rewards.

See the [API contract](api-contract.md#510-fat-fish-limited-activity) for
limits, verification, retries and retention.
