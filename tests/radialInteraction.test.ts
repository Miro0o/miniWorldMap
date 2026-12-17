import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrthographicCamera, Vector3 } from 'three';
import { layoutRadialGraph, type RadialLayout } from '../src/layout/radial/layoutRadial';
import { RadialRenderer, emptyActiveState } from '../src/render/RadialRenderer';
import type { SpatialIndex } from '../src/render/SpatialIndex';
import { DEFAULT_RADIAL_SETTINGS, type LabelVisibility } from '../src/settings';
import { buildWorldMap } from '../src/world/buildWorldMap';
import { buildVisibleWorldGraph, defaultVisibleGraphState } from '../src/world/visibleGraph';
import type { VisibleWorldGraph, WorldEdge, WorldNode } from '../src/world/types';
import { addHierarchyHighlights, createHighlightIndex } from '../src/view/radialHighlights';

interface EdgeVisual { key: string; edge: WorldEdge; points: { x: number; y: number }[] }
type HeadlessRenderer = Pick<RadialRenderer, 'camera' | 'hitTest' | 'screenToWorld' | 'worldToScreen' | 'setView' | 'resize' | 'fitToLayout' | 'getView'> & {
	currentLabelVisibility: LabelVisibility;
	revealDepthLimit: number;
	zoom: number;
	allEdgeVisuals: Map<string, EdgeVisual>;
	edgeVisuals: Map<string, EdgeVisual>;
	nodeHitIndex: SpatialIndex<WorldNode>;
	edgeHitIndex: SpatialIndex<EdgeVisual>;
	rebuildHitIndexes(graph: VisibleWorldGraph, layout: RadialLayout): void;
};

function renderer(graph: VisibleWorldGraph | null, layout: RadialLayout | null): HeadlessRenderer {
	const result = Object.assign(Object.create(RadialRenderer.prototype), {
		graph, layout, centerX: layout?.centerX ?? 0, centerY: layout?.centerY ?? 0,
		width: 1200, height: 800, zoom: 1, scheme: 'night', revealDepthLimit: Infinity,
		allEdgeVisuals: new Map(), edgeVisuals: new Map(), currentLabelVisibility: 'hover',
		camera: new OrthographicCamera(-600, 600, 400, -400, 0.1, 5000), renderer: { render() {}, setSize() {} },
		nodeMaterial: null, active: emptyActiveState(),
	}) as HeadlessRenderer;
	if (graph && layout) {
		result.rebuildHitIndexes(graph, layout);
		result.edgeVisuals = new Map(result.allEdgeVisuals);
	}
	return result;
}

afterEach(() => vi.unstubAllGlobals());

describe('radial interaction preservation', () => {
	it('projects and picks nodes and roads at their rendered locations after turning the camera', () => {
		const settings = { ...DEFAULT_RADIAL_SETTINGS, showLinkOverlay: true };
		const model = buildWorldMap(['a', 'b'].map((name) => ({ path: name + '.md', basename: name, kind: 'note' as const })),
			{ 'a.md': { 'b.md': 1 } }, {}, settings);
		const graph = buildVisibleWorldGraph(model, defaultVisibleGraphState(settings), settings);
		const layout = layoutRadialGraph(graph, { ringSpacing: 1160, nodeSpacing: 144, swirlStrength: 0 });
		const r = renderer(graph, layout);
		const note = layout.positions.get('a.md')!;
		const edge = graph.linkEdges[0]!;
		const points = r.allEdgeVisuals.get(edge.id)!.points;
		const middle = points[Math.floor(points.length / 2)]!;
		const cx = layout.centerX + 23, cy = layout.centerY - 70;
		for (const rotation of [0, Math.PI / 2, Math.PI, -0.74, 5 * Math.PI / 2]) {
			r.setView(cx, cy, 0.1, rotation);
			r.camera.updateMatrixWorld();
			const project = (point: { x: number; y: number }) => {
				const ndc = new Vector3(point.x, point.y, 0).project(r.camera);
				const x = (1 + ndc.x) * 600, y = (1 - ndc.y) * 400;
				const screen = r.worldToScreen(point.x, point.y);
				expect(screen.x).toBeCloseTo(x);
				expect(screen.y).toBeCloseTo(y);
				const world = r.screenToWorld(x, y);
				expect(world.x).toBeCloseTo(point.x);
				expect(world.y).toBeCloseTo(point.y);
				return { x, y };
			};
			const node = project(note), road = project(middle);
			expect(r.hitTest(node.x, node.y, false).nodeId).toBe('a.md');
			expect(r.hitTest(road.x, road.y, true, false).edge).toBe(edge);
			if (rotation === Math.PI) expect(r.worldToScreen(cx, cy + 100).y).toBeCloseTo(410);
		}
		expect(r.getView().rotation).toBeCloseTo(Math.PI / 2);
		r.setView(cx + 50, cy, 0.2);
		expect(r.getView().rotation).toBeCloseTo(Math.PI / 2);
	});

	it.each([1e6, 1e10])('fits a complete map of size %s and lets manual zoom go beyond its overview', (size) => {
		const layout = { positions: new Map(), width: size, height: size, centerX: size / 2, centerY: size / 2, readableZoom: 0.02 } as RadialLayout;
		const r = renderer(null, layout);
		expect(r.fitToLayout()).toBe(true);
		const overview = r.getView().zoom;
		expect(overview).toBeLessThan(layout.readableZoom!);
		for (const x of [0, size]) for (const y of [0, size]) {
			const screen = r.worldToScreen(x, y);
			expect(screen.x).toBeGreaterThanOrEqual(20); expect(screen.x).toBeLessThanOrEqual(1180);
			expect(screen.y).toBeGreaterThanOrEqual(20); expect(screen.y).toBeLessThanOrEqual(780);
		}
		r.setView(size / 2, size / 2, overview / 10);
		expect(r.getView().zoom).toBe(overview / 10);
		r.setView(size / 2, size / 2, 0);
		expect(r.getView().zoom).toBeGreaterThan(0);
		expect(r.getView().zoom).toBeLessThanOrEqual(overview / 10);
	});

	it.each([0, Math.PI / 4, Math.PI / 2])('fits asymmetric bounds while centering the chosen root at %s radians', (rotation) => {
		const layout = { positions: new Map([['', { x: 200000, y: 650000 }]]), width: 1e6, height: 1e6, readableZoom: 0.02 } as RadialLayout;
		const r = renderer(null, layout);
		r.setView(0, 0, 1, rotation);
		expect(r.fitToLayout('')).toBe(true);
		expect(r.getView().rotation).toBe(rotation);
		expect(r.worldToScreen(200000, 650000)).toEqual({ x: 600, y: 400 });
		for (const x of [0, 1e6]) for (const y of [0, 1e6]) {
			const screen = r.worldToScreen(x, y);
			expect(screen.x).toBeGreaterThanOrEqual(20); expect(screen.x).toBeLessThanOrEqual(1180);
			expect(screen.y).toBeGreaterThanOrEqual(20); expect(screen.y).toBeLessThanOrEqual(780);
		}
	});

	it('keeps hover-only labels across pan, zoom and resize', () => {
		vi.stubGlobal('window', { devicePixelRatio: 1 });
		const r = renderer(null, null);
		r.setView(20, -30, 1);
		expect(r.currentLabelVisibility).toBe('hover');
		r.setView(20, -30, 0.1);
		expect(r.currentLabelVisibility).toBe('hover');
		r.resize(900, 700);
		expect(r.currentLabelVisibility).toBe('hover');
	});

	it('keeps the node picking margin in screen pixels below the old zoom floor', () => {
		const model = buildWorldMap([{ path: 'Note.md', basename: 'Note', kind: 'note' }], {}, {}, DEFAULT_RADIAL_SETTINGS);
		const graph = buildVisibleWorldGraph(model, defaultVisibleGraphState(DEFAULT_RADIAL_SETTINGS), DEFAULT_RADIAL_SETTINGS);
		const layout = layoutRadialGraph(graph, { ringSpacing: 1160, nodeSpacing: 144, swirlStrength: 0 });
		const note = layout.positions.get('Note.md')!;
		note.x = 6e11; note.y = 4e11;
		layout.width = layout.height = 1e12;
		const r = renderer(graph, layout);
		Object.assign(r, { centerX: note.x, centerY: note.y, zoom: 1e-9 });
		expect(r.hitTest(609, 400, false).nodeId).toBe('Note.md');
		expect(r.hitTest(611, 400, false).nodeId).toBeNull();
	});

	it('matches exhaustive picking at all zoom levels, including roads, ties and reveal stages', () => {
		const records = Array.from({ length: 160 }, (_, i) => ({ path: `topic${i % 4}/note${i}.md`, basename: `note${i}`, kind: 'note' as const }));
		const links = Object.fromEntries(records.map((node, i) => [node.path, { [records[(i + 1) % records.length]!.path]: 1 }]));
		const settings = { ...DEFAULT_RADIAL_SETTINGS };
		const model = buildWorldMap(records, links, {}, settings);
		const graph = buildVisibleWorldGraph(model, { ...defaultVisibleGraphState(settings), rootPath: 'topic0', externalDetailMode: 'exact' }, settings);
		const layout = layoutRadialGraph(graph, { ringSpacing: 1160, nodeSpacing: 144, swirlStrength: 30 });
		const first = graph.nodes[0]!;
		const second = graph.nodes[1]!;
		layout.positions.set(second.id, { ...layout.positions.get(first.id)! });
		const indexed = renderer(graph, layout);
		const linear = Object.assign(Object.create(indexed), {
			nodeHitIndex: { query: () => graph.nodes },
			edgeHitIndex: { query: () => [...indexed.edgeVisuals.values()].filter(({ edge }) => edge.type !== 'hierarchy' && edge.type !== 'external-hierarchy') },
		}) as HeadlessRenderer;
		for (const depth of [1, Infinity]) {
			indexed.revealDepthLimit = depth;
			indexed.edgeVisuals = new Map([...indexed.allEdgeVisuals].filter(([, { edge }]) => layout.positions.get(edge.source)!.depth <= depth && layout.positions.get(edge.target)!.depth <= depth));
			for (const zoom of [1e-9, 0.00001, 0.001, 0.01, 0.1, 1, 6]) {
				indexed.zoom = zoom;
				const probes = [{ x: 0, y: 0 }, { x: 600, y: 400 }, { x: 1200, y: 800 }];
				for (const point of [...layout.positions.values()].slice(0, 24)) {
					const screen = indexed.worldToScreen(point.x, point.y);
					probes.push(screen, { x: screen.x + 6, y: screen.y - 3 });
				}
				for (const visual of [...indexed.edgeVisuals.values()].slice(-12)) {
					const point = visual.points[Math.floor(visual.points.length / 2)]!;
					probes.push(indexed.worldToScreen(point.x, point.y));
				}
				for (const { x, y } of probes) {
					for (const [links, nodes] of [[true, true], [true, false], [false, true]] as const) {
						expect(indexed.hitTest(x, y, links, nodes)).toEqual(linear.hitTest(x, y, links, nodes));
					}
				}
			}
		}
	});

	it('combines pinned hierarchy routes without changing ancestor/descendant selection', () => {
		const settings = { ...DEFAULT_RADIAL_SETTINGS };
		const model = buildWorldMap([
			{ path: 'A/B/one.md', basename: 'one', kind: 'note' },
			{ path: 'A/two.md', basename: 'two', kind: 'note' },
		], {}, {}, settings);
		const graph = buildVisibleWorldGraph(model, defaultVisibleGraphState(settings), settings);
		const index = createHighlightIndex(graph);
		const active = emptyActiveState();
		addHierarchyHighlights(index, 'A/B', 'hierarchy-parents', active);
		expect([...active.relatedNodes].sort()).toEqual(['', 'A', 'A/B']);
		addHierarchyHighlights(index, 'A', 'hierarchy-descendants', active);
		expect([...active.relatedNodes].sort()).toEqual(['', 'A', 'A/B', 'A/B/one.md', 'A/two.md']);
		expect(active.highlightedEdges.size).toBe(4);
	});
});
