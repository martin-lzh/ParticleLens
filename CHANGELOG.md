# Changelog

All notable changes are documented here. Versions follow Semantic Versioning.

## [Unreleased]

## [0.3.3] - 2026-12-12

### Fixed

- Require calibration for each new image. Uncalibrated CSV exports keep
  pixel data and leave physical measurements blank.
- Reject ambiguous automatic scale bars and apply inclusive physical
  diameter limits to fitted detections before duplicate suppression.
- Keep pending detections from overwriting edits, calibration changes or
  replacement images. Capture PNG annotations at the start of export.
- Retry PNG encoding when Safari returns no canvas blob.
- Forward advanced edge and contour settings to the native detector and
  align background correction rounding across Python and WebAssembly.
- Reject colliding batch filenames, report calibrated empty images with
  zero counts and stage CLI outputs until analysis completes.
- Serve the browser runtime in development and the bundled frontend in
  the local Python app. Refresh the detector manifest on online visits.
- Prepare locked Python 3.13 dependencies before browser tests and check
  both launch paths in CI.

### Security

- Update Pillow, ESLint, Vite, Vitest and affected transitive dependencies.
  This release also includes the brace-expansion and source-map-js fixes
  from the 0.3.2 development build.

## [0.3.2] - 2026-10-18

### Security

- Updated brace-expansion to 5.0.12 to fix denial-of-service vulnerabilities in
  brace expansion parsing in development dependencies.
- Updated source-map-js to 1.2.2 to fix an event-loop denial of service through
  indexed source-map section offsets in the build toolchain.

## [0.3.1] - 2026-09-13

### Added

- Automatically publish GitHub Releases with tested Windows packages and checksums
  after version bumps reach main and CI succeeds.

### Security

- Updated Vitest and its mocker to 5.0.0 to fix redirect-mock path traversal
  and arbitrary file reads in development servers.
- Updated brace-expansion to 5.0.9 and nanoid to 3.3.19 to fix denial-of-service
  vulnerabilities in development dependencies.

## [0.3.0] - 2026-08-10

### Added

- Added a canvas-first mobile workspace that keeps the live processed image
  visible while tuning detection parameters.
- Added a draggable two-state mobile tuning drawer with dedicated brightness,
  contrast, gamma, sensitivity, and diameter controls.
- Added complete mobile Data, Distribution, and Export views with responsive
  statistics, chart controls, export actions, and illustrated option guidance.
- Added a horizontally scrollable mobile image-editing toolbar for selection,
  panning, circle drawing, scale calibration, zoom, fit, original preview, and
  deletion.
- Added mobile design references, implementation comparisons, and dedicated
  iPhone SE visual QA coverage.

### Changed

- Reworked the mobile navigation and analysis layout around the image canvas
  instead of full-screen sidebars.
- Made the tuning drawer default to a compact labeled state and respond to
  drag thresholds and keyboard controls.
- Simplified mobile result summaries, spacing, distribution controls, export
  sizing, and tab separation for narrow screens.
- Standardized single-value parameter readouts so they remain centered and
  update live across brightness, contrast, gamma, and sensitivity.
- Refined the detection settings sidebar layout across responsive breakpoints.

### Fixed

- Kept mobile upload, toolbar, drawer, analysis, and export controls inside a
  375 x 667 viewport without clipping or unnecessary page navigation.
- Kept export color and numeric inputs, secondary actions, and primary actions
  at consistent touch-friendly heights.
- Constrained illustrated information tooltips to the mobile viewport.

## [0.2.2] - 2026-08-08

### Added

- Added a screenshot-based user guide that walks through the included generated
  example from calibration and detection to review, correction, and export.
- Added contour-based circle candidates to recover clear rings missed by the
  Hough detector.
- Added user-adjustable edge, support, circle-fit, and contour-coverage controls
  under a collapsed Advanced settings section.
- Added live image-adjustment previews for brightness, manual contrast, gamma,
  CLAHE, and background correction.
- Added shared color or grayscale rendering for the workspace and annotated PNG
  exports without modifying the source image.

### Changed

- Detection parameters and image adjustments are now grouped under Advanced
  settings so the default calibration workflow stays focused.
- Particle detection and annotated-image export now use the same adjustment
  parameters shown in the preview.
- Image adjustments begin rendering immediately and display completed
  intermediate frames while the user continues dragging a control.
- Original-image comparison is now a press-and-hold action in the canvas tool
  rail; releasing it always restores the processed preview.
- Browser runtime upgrades now use a versioned manifest and content-addressed
  assets so an older service worker cannot mix a stale Python core with the
  current preview worker.

## [0.2.1] - 2026-07-29

### Fixed

- Kept the scale-length and length-per-pixel inputs vertically aligned when
  the English length-per-pixel label wraps onto two lines.

## [0.2.0] - 2026-07-29

### Added

- Browser-only GitHub Pages app powered by Pyodide 0.28.3, NumPy 2.2.5, and
  OpenCV 4.11.0 in a Web Worker.
- Verified byte-accurate runtime download progress and integrity manifest.
- Service Worker caching, retry, cache repair, and offline reload.
- Custom domain configuration for `particlelens.liuzhaohan.com`.
- Browser parity, offline, privacy, 20 MP, Pages, and Windows packaging checks.
- Per-user Windows installer with Start Menu and uninstall integration.
- Open-source contribution, conduct, security, ownership, issue, and PR files.
- Packaged launcher `--self-test`.

### Changed

- Shared the detection algorithm between CLI, native local app, Windows builds,
  and browser execution.
- Sent raw image bytes to the native local API instead of Base64.
- Made the Web App the primary documented entry point.

### Validation note

Validation uses deterministic synthetic images and clearly licensed public
samples. It does not yet include private research images or claim coverage of
every scientific imaging workflow.

[Unreleased]: https://github.com/martin-lzh/ParticleLens/compare/v0.3.3...development
[0.3.3]: https://github.com/martin-lzh/ParticleLens/compare/v0.3.1...v0.3.3
[0.3.2]: https://github.com/martin-lzh/ParticleLens/compare/v0.3.1...577a2b836e2208fe3853bea08b4058f20112703f
[0.3.1]: https://github.com/martin-lzh/ParticleLens/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/martin-lzh/ParticleLens/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/martin-lzh/ParticleLens/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/martin-lzh/ParticleLens/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/martin-lzh/ParticleLens/compare/v0.1.1...v0.2.0
