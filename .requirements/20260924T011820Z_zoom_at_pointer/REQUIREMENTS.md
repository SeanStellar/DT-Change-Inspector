# Requirements

## As Is
The Electron renderer changes `state.zoom` on wheel events but leaves `panX` and `panY` unchanged. The displayed image therefore zooms around the canvas center, not the mouse pointer.

## To Be
Wheel zoom keeps the image location under the pointer fixed on screen while changing zoom. This applies to the single-image view and both panes of compare view. Keyboard `+` and `-` behavior remains unchanged.

## Requirements
1. A wheel event over the image canvas adjusts zoom around the pointer's canvas coordinate.
2. The image point under the pointer remains at that same canvas coordinate after zoom, within floating-point tolerance.
3. Zoom bounds remain 0.05 through 20; when a bound is reached, the anchor remains stable for the actual clamped zoom change.
4. Existing wheel prevention, render scheduling, pan behavior, and keyboard zoom behavior remain intact.

## Acceptance Criteria
1. Single-image and compare-view wheel events use pointer-anchored zoom.
2. A pure coordinate test verifies the anchor remains fixed for both zoom-in and zoom-out, including clamped zoom.
3. Wheel events at minimum/maximum zoom do not introduce pan drift.
4. Existing renderer and annotation-coordinate tests pass, and the full test suite passes.

## Testing Plan
- Unit-test the pure zoom/pan calculation for zoom-in, zoom-out, and a clamped no-op.
- Assert renderer wheel handler obtains canvas coordinates from the event and recalculates pan before scheduling render.
- Run `pnpm test`.

## Implementation Plan
1. Add failing unit tests for a pure pointer-anchor pan calculation in the existing annotation coordinate helper; run that test file and confirm it fails because the helper is absent.
2. Implement the minimal helper and use it in the wheel handler with the actual bounded zoom; rerun the focused tests.
3. Run the complete Electron test suite.
