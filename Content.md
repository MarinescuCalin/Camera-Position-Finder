# Content

## Chapter 1 — `src/main.tsx`
- `src/main.tsx:1`: React entrypoint that mounts `App` into `#root` and pulls global `styles.css`.

## Chapter 2 — `src/App.tsx`
- `src/App.tsx:9`: Utility helpers (`uid`, coordinate clamp/snap, blueprint file loader, SVG arc builder).
- `src/App.tsx:104`: `calculateClippedFOV` ray-casts against obstacles to draw wall-respecting camera FOV polygons.
- `src/App.tsx:195`: `BlueprintStage` renderer for blueprint image, HUD, wall draft overlay, camera FOV layers, drag/select handlers.
- `src/App.tsx:479`: Top-level mode/state initialization (landing/auto/manual toggles, wall detection params, catalog/search, selections).
- `src/App.tsx:522`: Derived selections (`filteredModels`, `selectedModel`, `manualCoverage` from placements and catalog).
- `src/App.tsx:535`: Auto-mode blueprint upload handler using `loadBlueprintFromFile` and initial selection tracking.
- `src/App.tsx:551`: Manual-mode blueprint upload/reset, clearing placements and selection.
- `src/App.tsx:559`: Auto optimization runner invoking `optimizePlacement` with target count/min-gain options and status messaging.
- `src/App.tsx:579`: Manual placement, drag, and rotation handlers with optional snap-to-wall behavior.
- `src/App.tsx:603`: Wall drafting controls (add points, finalize polygon, cancel/clear) persisting obstacles to the active blueprint.
- `src/App.tsx:634`: `detectWalls` integration calling `detectWallsFromBlueprint`, storing obstacles/corners, and syncing blueprints.
- `src/App.tsx:657`: Blueprint sync helpers, context switcher (interior/exterior), and handoff to manual mode.
- `src/App.tsx:676`: Blueprint card list and upload CTA shared across auto/manual flows.
- `src/App.tsx:711`: Page shell and header with platform chip and mode switch.
- `src/App.tsx:741`: Landing mode hero/CTA cards for choosing auto vs manual workflow.
- `src/App.tsx:794`: Auto-mode panels for blueprint upload, wall detection sliders, camera catalog search/selection, target count, and optimize action.
- `src/App.tsx:910`: Auto results viewer with coverage/cost chips, read-only `BlueprintStage`, legend, notices, and zoom/reset controls.
- `src/App.tsx:1016`: Manual-mode controls for coverage summary, context select, wall detection toggle, drawing toolbar, zoom, and blueprint upload/import.
- `src/App.tsx:1214`: Manual placement legend/list with selection highlighting and guidance notice.

## Chapter 3 — `src/styles.css`
- `src/styles.css:1`: Root palette, typography, spacing tokens for the UI theme.
- `src/styles.css:50`: Layout shell, surface panels, header, button, chip, and grid/card styling.
- `src/styles.css:206`: Form controls, stack/panel titles, inputs, tags, and hero/section spacing.
- `src/styles.css:284`: Blueprint canvas container, overlay, legend, dot markers, and pill/notice treatments.
- `src/styles.css:411`: Canvas empty state, HUD badges, floating info block, and checkerboard background.
- `src/styles.css:459`: Range/checkbox/select styling, heading sizes, and responsive tweaks for small screens.

## Chapter 4 — `src/types.ts`
- `src/types.ts:1`: Core geometry types (`Point`) and obstacle typing (walls/windows/doors).
- `src/types.ts:14`: `Blueprint` shape (image metadata, grid cell size, obstacles, detected corners, context).
- `src/types.ts:26`: `CameraModel` attributes (FOV, range, pricing, vendor/category tags).
- `src/types.ts:39`: `CameraPlacement` with model link, position, and rotation.
- `src/types.ts:46`: `CoverageResult` structure for coverage metrics and stop reasons.

## Chapter 5 — `src/data/cameraCatalog.ts`
- `src/data/cameraCatalog.ts:3`: Catalog of 30 surveillance camera models with vendor, FOV, range, resolution, price, and color coding.

## Chapter 6 — `src/lib/optimizer.ts`
- `src/lib/optimizer.ts:3`: Geometry helpers for point keys and polygon containment.
- `src/lib/optimizer.ts:20`: Grid construction over the blueprint with obstacle masking.
- `src/lib/optimizer.ts:44`: Segment intersection and `lineBlockedByObstacles` to stop FOV through walls.
- `src/lib/optimizer.ts:71`: `computeCoverageForCamera` FOV coverage set respecting range, FOV, and wall occlusion.
- `src/lib/optimizer.ts:110`: Building boundary detection and `isInsideBuilding` checks for candidate filtering.
- `src/lib/optimizer.ts:157`: `detectCorners` fallback corner extraction from obstacle polygons.
- `src/lib/optimizer.ts:213`: `generateCandidates` grid sampling inside bounds for general placement points.
- `src/lib/optimizer.ts:228`: `generateWallCandidates` interior-facing wall midpoints with inward rotations.
- `src/lib/optimizer.ts:287`: `snapToWall` projection to nearest wall/boundary segment.
- `src/lib/optimizer.ts:318`: Rotation enumeration helper based on FOV width.
- `src/lib/optimizer.ts:331`: `optimizePlacement` greedy loop prioritizing corners/walls/grid, stop conditions, and gain-based early exit.
- `src/lib/optimizer.ts:481`: `computeManualCoverage` aggregation for user-placed cameras against the grid.

## Chapter 7 — `src/lib/wallDetector.ts`
- `src/lib/wallDetector.ts:3`: Wall detection options plus luminance/normalization helpers.
- `src/lib/wallDetector.ts:23`: `sobelEdgeDetection` grayscale gradient pass.
- `src/lib/wallDetector.ts:66`: `nonMaxSuppression` to thin edges.
- `src/lib/wallDetector.ts:106`: `cannyThreshold` with hysteresis for edge tracking.
- `src/lib/wallDetector.ts:149`: Text-artifact detection via `detectShortLinePattern` and `detectTextRegions` filtering.
- `src/lib/wallDetector.ts:230`: Adaptive threshold calculation from edge statistics.
- `src/lib/wallDetector.ts:272`: Line typing and `checkLineThickness` for wall edge width sampling.
- `src/lib/wallDetector.ts:314`: `houghLineDetection` with adaptive gaps and diagonal support.
- `src/lib/wallDetector.ts:442`: `mergeLines` to combine collinear segments.
- `src/lib/wallDetector.ts:524`: `detectCornersFromLines` grouping endpoints into corner candidates.
- `src/lib/wallDetector.ts:572`: Gap/window helper geometry (`areParallel`, `perpendicularDistance`, `findGapBetweenLines`).
- `src/lib/wallDetector.ts:647`: `detectRealDoors` gap-sized openings between parallel walls.
- `src/lib/wallDetector.ts:689`: `detectWindows` double-line frame identification.
- `src/lib/wallDetector.ts:712`: `detectDoorGaps` separator to keep walls while tagging doors/windows.
- `src/lib/wallDetector.ts:729`: `linesToWallPolygons` scaling detected lines into obstacle polygons.
- `src/lib/wallDetector.ts:772`: `detectWallsFromBlueprint` pipeline (canvas sampling, edge detection, text filter, Hough, merging, corner extraction, door/window handling).

## Chapter 8 — `src/lib/validation.ts`
- `src/lib/validation.ts:10`: `testWallDetection` harness wrapping `detectWallsFromBlueprint`.
- `src/lib/validation.ts:42`: `testFOVOcclusion` coverage reasonableness check for a single camera vs walls.
- `src/lib/validation.ts:71`: `testRangeBounds` guard that camera range stays within blueprint bounds.
- `src/lib/validation.ts:110`: `runFullValidation` orchestrating wall, FOV, and range tests.
- `src/lib/validation.ts:163`: `generateDebugInfo` formatter for blueprint, walls, and camera metadata.

## Chapter 9 — `src/global.d.ts`
- `src/global.d.ts:3`: Global typing for `window.optimalApp.platform` exposed from Electron preload.

## Chapter 10 — `electron/main.js`
- `electron/main.js:1`: Electron bootstrap creating the main window, dev/prod loader, devtools toggle, and external link handler.

## Chapter 11 — `electron/preload.js`
- `electron/preload.js:1`: Preload bridge exposing `optimalApp.platform` to the renderer context.

## Chapter 12 — `vite.config.ts`
- `vite.config.ts:1`: Vite + React config with build output to `build/renderer` and alias `@` → `./src`.
