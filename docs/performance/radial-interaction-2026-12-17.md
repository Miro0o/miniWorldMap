# 2D map interaction and spacing

The baseline was `a99d7e8`. Both builds used the same hierarchy scope (`hierarchy-all`), automatic labels, 4,200-node limit, 1,200 visible link limit, depth 20, and zero spin. No limits were added to selected names or highlighted routes.

## Interaction

The comparison used a 1,440 × 900 headless Chrome viewport and anonymized data. Each pair of builds used identical coordinates from the baseline layout. The first fixture contained the directory hierarchy. The second also included an approximation of wiki and Markdown links. Names were replaced with strings of similar length and script. The source vault, generated fixtures, and note contents are excluded from the repository.

Each measurement covers selection resolution, geometry updates, label planning, DOM updates and a forced layout read. WebGL drawing was stubbed in the paired comparison. The values are medians of seven cycles following one cold cycle. Each cycle selected the largest branch, repeated the selection, panned by one CSS pixel, zoomed by 1.5%, cleared the selection and restored the camera.

| Fixture | Label IDs matched | Highlighted edges | Main thread, old → new | New text frame ready |
| --- | ---: | ---: | ---: | ---: |
| 3,327 nodes, 1× pixel ratio | 3,105 | 3,101 | 96.2 → 4.5 ms | 58.8 ms |
| 3,620 nodes with estimated links, 2× pixel ratio | 3,425 | 3,424 | 128.5 → 4.4 ms | 265.5 ms |

Text frame readiness includes the wait for a background paint and transfer to the visible canvas. The baseline layout read excludes the browser's own paint and compositing. These measurements cannot establish end-to-end presentation latency in Obsidian. At 2× the first selection took 21.1 ms of main-thread work and 392.6 ms until the new text frame was ready. A large redraw can still take several frames. Timings from different rows reflect different workloads as well as different pixel ratios.

## Layout

Each build independently laid out the same input. The new compact layout distributes the circumference demand across depth steps, alternates large branches between the sides of each fan and projects the angular targets onto the existing spacing constraints. A different placement may admit a different set of automatic labels.

| Fixture | Median nearest center distance at fit, old → new | Largest empty arc at depth 9, old → new |
| --- | ---: | ---: |
| Hierarchy | 0.96 → 1.51 CSS px | 89.6° → 59.0° |
| Hierarchy with estimated links | 0.75 → 1.35 CSS px | 87.5° → 56.5° |

At overview scale several thousand node centers can still be closer together than their rendered diameters. The measurements above predate collision filtering for highlighted labels. During hover, selection and pinning, the 2D renderer shows all highlighted names in each connected group of up to five overlapping labels. In larger groups only the current hovered or selected node keeps its name visible. All highlighted nodes and routes remain visible.

## Lifetime checks

With the new layout and software WebGL enabled at 2×, the first selection took 55.8 ms on the main thread and 873.2 ms until text readiness. The medians of the next five selections were 5.7 ms and 283.3 ms respectively. This run also admitted three additional automatic labels. The 3,424 highlighted edges were unchanged.

Separate runs used the new layout with WebGL enabled through SwiftShader. Each run alternated selection and clearing with camera changes in three groups of 100 iterations. The highlight mesh retained its geometry, the active view contained two canvases, and disposal removed both. The 2× run reported 9.2, 9.2 and 9.3 MB of main-thread JavaScript heap after forced collection, then 4.9 MB after disposal. These figures exclude worker, graphics and other native allocations. They do not rule out a renderer crash in a running vault.

For repeatable checks, run `npm test`. The suites in `radialPerformance.test.ts`, `radialText.test.ts`, `radialPointer.test.ts` and `compactBands.test.ts` cover full-subtree selection, resource reuse, stale work, worker failure, input coalescing, and geometric constraints. The unit tests use generated data and make no machine-specific timing assertions.

## Full Map

This follow-up compared the interaction refactor above with the subsequent Full Map changes. A local scan of 6,538 Markdown notes yielded 12,426 displayed nodes, 12,425 hierarchy edges and 9,799 note links after folding folder notes and including unresolved targets. The scan estimated links from the files. Obsidian's live metadata cache may resolve them differently.

On this input a single timed Node run per version took 18.49 s and 11.24 s respectively for layout alone. Both returned finite coordinates for every node. The timing excludes scanning, graph construction, rendering and animation.

In headless Chrome the previous version hid the existing canvas while waiting for the new layout. The new version kept it visible. Stepping through every depth of the anonymized fixture created three distinct geometries for nodes, hierarchy edges and note links, down from 57 over the same sequence. These are cumulative allocations. In the 1× and 2× software WebGL runs, the worker returned all positions, every depth matched the expected vertex counts, and the restored canvas had the same number of non-background pixels after simulated context loss. These checks did not reproduce a persistent failure inside Obsidian.

The `worldMap`, `worldComputation`, `radialViewHistory` and `radialSceneReuse` tests cover complete graph membership above the atlas limits, worker cancellation and timeout, retry after a failed scene upload, and uninterrupted loading feedback.
