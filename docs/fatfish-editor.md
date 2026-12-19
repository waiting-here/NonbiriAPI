# Fat Fish level editor

**Before upgrading to v1.6.1, export the designs you want to keep.**
The [schema 65 reset](database-upgrades.md#fat-fish-data-loss-in-schema-65)
removes the old library, published periods and play history.

## Publish a playable level

1. Open **Limited-time activities → Fat Fish → Levels and versions** in the administrator station. Start a draft or open an existing level.
2. Select **Playtest this level**. The editor saves and checks the draft. Start the free playtest and earn at least one star. Wait for the server to verify the result.
3. Select **Publish version**. If you changed the draft, save it and check whether the editor needs a new playtest.
4. Choose the published version under **Periods and nodes**. Existing periods keep their current versions. Publishing a level alone opens no event.

## Fix a draft

The status beside **Save draft** explains missing titles, unplaced legacy fish and invalid shapes. Select an issue to find its object or field. Technical error details remain available in a disclosure. Geometry previews must be corrected or cancelled before saving.

## Place and edit objects

On desktop, creation tools appear on the left, the canvas in the middle and selected-object properties on the right. New shapes appear near the visible center. **Add Fish** lets you place several fish in a row. A translucent fish and arrow preview the next position and direction. Red previews identify collisions. Press Escape to stop.

- Select a shape before editing its vertices, outer contour or holes. In vertex mode, Delete removes only the selected vertex.
- Use the eight direction buttons or enter a clockwise angle. At 0° the fish faces right. Numeric edits become one undo step when you leave the field or press Enter.
- Use Ctrl + wheel to zoom at the pointer, Space + drag to pan, and **Fit screen** to see the whole level again.
- Arrow keys move the selection by 8 pixels with grid snapping enabled, or 5 pixels without it. Hold Shift for 1-pixel adjustments.
- **File** contains import, export, examples, optional server checks and deletion. Deleting a library entry keeps all its published versions.

On phones, use one finger to select objects or pan empty space, and two fingers to zoom. Properties and playtesting remain available. Use a computer for contour and vertex editing. Secondary actions are under More.

To reuse a level, import an exported file or a 0.6 file from **File**. The editor identifies older rules and converts them only when you request it.
