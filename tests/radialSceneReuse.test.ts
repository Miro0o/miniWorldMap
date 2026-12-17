import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrthographicCamera, Scene, type Points, type LineSegments } from 'three';
import { RadialRenderer, emptyActiveState, type RadialActiveState } from '../src/render/RadialRenderer';
import { layoutRadialGraph } from '../src/layout/radial/layoutRadial';
import { DEFAULT_RADIAL_SETTINGS } from '../src/settings';
import { buildWorldMap } from '../src/world/buildWorldMap';
import { buildVisibleWorldGraph, defaultVisibleGraphState } from '../src/world/visibleGraph';
import { createHighlightIndex } from '../src/view/radialHighlights';
import type { RadialHighlightMesh } from '../src/render/RadialHighlightMesh';

class Label {
	className = '';
	textContent = '';
	style: Record<string, string> = {};
	setText(text: string) { this.textContent = text; }
	addClass(name: string) { this.className += ` ${name}`; }
	remove() {}
}

type HeadlessRenderer = Pick<RadialRenderer, 'setData' | 'setActive' | 'setTheme' | 'setView' | 'showLoadingMask' | 'clearLoadingMask'> & {
	nodePoints: Points;
	highlightSegments: RadialHighlightMesh;
	updateNodeDim(): void;
	hierarchySegments: LineSegments;
	linkSegments: LineSegments;
	ringSegments: LineSegments | null;
	labelElements: Map<string, Label>;
	revealDepthLimit: number;
	active: RadialActiveState;
	sceneAppearance: unknown;
	setRevealDepthLimit(depth: number): void;
	disposeObjects(): void;
};

const renderers: HeadlessRenderer[] = [];
beforeEach(() => vi.stubGlobal('window', { devicePixelRatio: 1 }));
afterEach(() => {
	for (const renderer of renderers.splice(0)) renderer.disposeObjects();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function fixture() {
	const records = Array.from({ length: 20 }, (_, i) => ({ path: `A/note${i}.md`, basename: `note${i}`, kind: 'note' as const }));
	const model = buildWorldMap(records, { 'A/note0.md': { 'A/note1.md': 1 } }, {}, DEFAULT_RADIAL_SETTINGS);
	const graph = buildVisibleWorldGraph(model, defaultVisibleGraphState(DEFAULT_RADIAL_SETTINGS), DEFAULT_RADIAL_SETTINGS);
	const layout = layoutRadialGraph(graph, { ringSpacing: 1160, nodeSpacing: 144, swirlStrength: 0 });
	const renderer = Object.assign(Object.create(RadialRenderer.prototype), {
		graph: null, layout: null, centerX: layout.centerX, centerY: layout.centerY, width: 1200, height: 800,
		zoom: 0.1, scheme: 'night', revealDepthLimit: Infinity, active: emptyActiveState(),
		allEdgeVisuals: new Map(), edgeVisuals: new Map(), scene: new Scene(),
		camera: new OrthographicCamera(), renderer: { render() {}, setClearColor() {} },
		labelRoot: { createDiv: () => new Label(), appendChild() {}, empty() {} }, labelElements: new Map(),
	}) as HeadlessRenderer;
	renderers.push(renderer);
	renderer.setData(graph, layout, 'auto');
	return { renderer, graph, layout };
}

function snapshot(renderer: HeadlessRenderer) {
	return {
		objects: [renderer.nodePoints, renderer.hierarchySegments, renderer.linkSegments, renderer.ringSegments].map((object) => object ? {
			attributes: Object.fromEntries(Object.entries(object.geometry.attributes).map(([name, attribute]) => [name, Array.from(attribute.array)])),
			material: (Array.isArray(object.material) ? object.material : [object.material]).map((material) => ({ ...material.toJSON(), uuid: undefined })),
		} : null),
		labels: [...renderer.labelElements].map(([id, label]) => ({ id, className: label.className, text: label.textContent, style: { ...label.style } })),
	};
}

describe('unchanged radial scene reuse', () => {
	it('keeps labels upright and reuses the selected path when flipping the view', () => {
		const { renderer, graph, layout } = fixture();
		renderer.setActive(createHighlightIndex(graph).resolve('A', null, 'hierarchy-parents', [], []), 'hover');
		const geometry = renderer.highlightSegments.geometry;
		const select = vi.spyOn(renderer.highlightSegments, 'select');
		const label = renderer.labelElements.get('A')!;
		const point = layout.positions.get('A')!;
		const before = label.style.transform;
		renderer.setView(layout.centerX, layout.centerY, 0.1, Math.PI);
		const after = label.style.transform!;
		expect(after).not.toBe(before);
		expect(after).toMatch(/^translate3d\(/);
		expect(parseFloat(after.slice('translate3d('.length))).toBeCloseTo(600 - (point.x - layout.centerX) * 0.1, 1);
		expect(parseFloat(after.split(',')[1]!)).toBeGreaterThan(400 + (point.y - layout.centerY) * 0.1);
		expect(renderer.highlightSegments.geometry).toBe(geometry);
		expect(select).not.toHaveBeenCalled();
		renderer.setView(layout.centerX, layout.centerY, 0.1, 0);
		expect(label.style.transform).toBe(before);
	});

	it('keeps only the active name when reusing a crowded branch on repeated selection', () => {
		const { renderer, graph, layout } = fixture();
		const index = createHighlightIndex(graph);
		renderer.setView(layout.centerX, layout.centerY, 0.001);
		renderer.setActive(index.resolve('A', null, 'hierarchy-direct-children', [], []), 'auto');
		expect([...renderer.labelElements.keys()]).toEqual(['A']);
		const current = renderer.labelElements.get('A');
		const select = vi.spyOn(renderer.highlightSegments, 'select');
		const dim = vi.spyOn(renderer, 'updateNodeDim');
		renderer.setActive(index.resolve('A', null, 'hierarchy-direct-children', [], []), 'auto');
		expect([...renderer.labelElements.keys()]).toEqual(['A']);
		expect(renderer.labelElements.get('A')).toBe(current);
		expect(select).not.toHaveBeenCalled();
		expect(dim).not.toHaveBeenCalled();
	});

	it('keeps the last map visible and cancels an old fade when another load begins', () => {
		vi.useFakeTimers();
		vi.stubGlobal('window', { devicePixelRatio: 1, setTimeout, clearTimeout });
		vi.stubGlobal('cancelAnimationFrame', vi.fn());
		const { renderer } = fixture();
		const classes = new Set(['is-radial-preparing']);
		const overlay = { addClass: vi.fn(), removeClass: vi.fn(), setText: vi.fn(), remove: vi.fn() };
		Object.assign(renderer, { container: {
			createDiv: () => overlay,
			addClass: (key: string) => classes.add(key),
			removeClass: (key: string) => classes.delete(key),
		} });
		renderer.setRevealDepthLimit(0);
		renderer.showLoadingMask('first');
		expect(classes.has('is-radial-preparing')).toBe(false);
		expect(renderer.revealDepthLimit).toBe(Infinity);
		renderer.clearLoadingMask(true);
		renderer.showLoadingMask('next');
		vi.advanceTimersByTime(300);
		expect(overlay.setText).toHaveBeenCalledWith('next');
		expect(overlay.remove).not.toHaveBeenCalled();
		renderer.clearLoadingMask(true);
		vi.advanceTimersByTime(300);
		expect(overlay.remove).toHaveBeenCalledOnce();
	});

	it('retains node and road buffers while matching a fresh scene for labels and active state', () => {
		const { renderer, graph, layout } = fixture();
		const nodes = renderer.nodePoints.geometry;
		const tree = renderer.hierarchySegments.geometry;
		const links = renderer.linkSegments.geometry;
		for (const visibility of ['auto', 'hover'] as const) {
			renderer.setActive({ ...emptyActiveState(), activeNodeId: 'A', labelNodes: new Set(['A']), dimOthers: true }, visibility);
			renderer.setData(graph, layout, visibility);
			expect(renderer.nodePoints.geometry).toBe(nodes);
			expect(renderer.hierarchySegments.geometry).toBe(tree);
			expect(renderer.linkSegments.geometry).toBe(links);
		}
		const reused = snapshot(renderer);
		const oldLabel = renderer.labelElements.get('A');
		renderer.sceneAppearance = null;
		renderer.setData(graph, layout, 'hover');
		const rebuilt = snapshot(renderer);
		expect(reused).toEqual(rebuilt);
		expect(renderer.labelElements.get('A')).not.toBe(oldLabel);
	});

	it('reuses buffers through interrupted reveals and rebuilds for changed guides, theme and geometry', () => {
		const { renderer, graph, layout } = fixture();
		let previous = renderer.nodePoints.geometry;
		renderer.setData(graph, layout, 'auto', true);
		expect(renderer.ringSegments).not.toBeNull();
		expect(renderer.nodePoints.geometry).not.toBe(previous);
		previous = renderer.nodePoints.geometry;
		renderer.setTheme('day');
		renderer.setData(graph, layout, 'auto', true);
		expect(renderer.nodePoints.geometry).not.toBe(previous);
		previous = renderer.nodePoints.geometry;
		const tree = renderer.hierarchySegments.geometry;
		const links = renderer.linkSegments.geometry;
		renderer.setRevealDepthLimit(0);
		expect(renderer.nodePoints.geometry.drawRange.count).toBe(1);
		expect(tree.drawRange.count).toBe(0);
		expect(links.drawRange.count).toBe(0);
		const index = previous.getIndex();
		expect(index).not.toBeNull();
		renderer.setRevealDepthLimit(1);
		expect(previous.drawRange.count).toBe(2);
		expect(tree.drawRange.count).toBe(2);
		expect(links.drawRange.count).toBe(0);
		renderer.setData(graph, layout, 'auto', true);
		expect(renderer.nodePoints.geometry).toBe(previous);
		renderer.setRevealDepthLimit(Infinity);
		renderer.setData(graph, layout, 'auto', true);
		expect(renderer.nodePoints.geometry).toBe(previous);
		expect(renderer.hierarchySegments.geometry).toBe(tree);
		expect(renderer.linkSegments.geometry).toBe(links);
		expect(previous.getIndex()).toBe(index);
		expect(previous.drawRange.count).toBe(graph.nodes.length);
		expect(links.drawRange.count).toBe(links.getAttribute('position').count);
		expect(tree.drawRange.count).toBe(tree.getAttribute('position').count);
		expect(renderer.nodePoints.geometry.getAttribute('position').count).toBe(graph.nodes.length);
		previous = renderer.nodePoints.geometry;
		renderer.setData(graph, structuredClone(layout), 'auto', true);
		expect(renderer.nodePoints.geometry).not.toBe(previous);
		renderer.setData(graph, layout, 'auto', true);
		previous = renderer.nodePoints.geometry;
		vi.stubGlobal('window', { devicePixelRatio: 2 });
		renderer.setData(graph, layout, 'auto', true);
		expect(renderer.nodePoints.geometry).not.toBe(previous);
	});
});
