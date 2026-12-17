import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrthographicCamera, Scene } from 'three';
import { RadialRenderer, emptyActiveState, type RadialActiveState } from '../src/render/RadialRenderer';
import { RadialLabelOccupancy, radialLabelBounds } from '../src/render/radialLabelPlacement';
import type { RadialLayout, RadialPoint } from '../src/layout/radial/layoutRadial';
import type { LabelVisibility } from '../src/settings';
import type { VisibleWorldGraph, WorldNode } from '../src/world/types';

class TestLabel {
	className = '';
	textContent = '';
	style: Record<string, string> = {};
	setText(text: string): void { this.textContent = text; }
	addClass(name: string): void { this.className += ` ${name}`; }
	remove(): void {}
}

type LabelRenderer = Pick<RadialRenderer, 'setView' | 'resize' | 'refreshLabelStyle'> & {
	labelElements: Map<string, TestLabel>;
	active: RadialActiveState;
	buildNodes(graph: VisibleWorldGraph, layout: RadialLayout): void;
	updateLabels(visibility?: LabelVisibility): void;
};

function node(id: string, type: WorldNode['type'] = 'note', overrides: Partial<WorldNode> = {}): WorldNode {
	return {
		id, path: id, title: id, type, parentId: '', depth: 1,
		noteCount: 1, linkCount: 0, backlinkCount: 0, descendantCount: 0,
		...overrides,
	};
}

function renderer(entries: { node: WorldNode; x: number; y?: number }[], options: { width?: number; height?: number; rootId?: string; focusId?: string; depthLimit?: number } = {}): LabelRenderer {
	const nodes = entries.map(({ node }) => node);
	const graph: VisibleWorldGraph = {
		nodes, nodesById: new Map(nodes.map((node) => [node.id, node])),
		hierarchyEdges: [], linkEdges: [], hoverLinkEdges: [], rootId: options.rootId ?? '', focusId: options.focusId ?? null,
		hiddenNodeCount: 0, externalNodeCount: 0, externalFileCount: 0, externalGroupCount: 0,
	};
	const positions = new Map<string, RadialPoint>(entries.map(({ node, x, y = 0 }) => [node.id, {
		x, y, homeX: x, homeY: y, radius: Math.hypot(x, y), homeRadius: Math.hypot(x, y),
		angle: 0, homeAngle: 0, depth: node.depth, nodeRadius: 8, centerX: 0, centerY: 0, external: false,
	}]));
	const layout: RadialLayout = {
		positions, rings: [], routes: new Map(), bounds: { minX: -10000, minY: -10000, maxX: 10000, maxY: 10000 },
		width: 20000, height: 20000, centerX: 0, centerY: 0, ringSpacing: 1160, nodeSpacing: 144,
	};
	const result = Object.assign(Object.create(RadialRenderer.prototype), {
		graph, layout, centerX: 0, centerY: 0, width: options.width ?? 1200, height: options.height ?? 800,
		zoom: 1, scheme: 'night', revealDepthLimit: options.depthLimit ?? Infinity,
		currentLabelVisibility: 'auto', active: emptyActiveState(), scene: new Scene(),
		camera: new OrthographicCamera(), renderer: { render() {}, setSize() {} },
		labelRoot: { createDiv: () => new TestLabel(), appendChild() {} }, labelElements: new Map(),
	}) as LabelRenderer;
	result.buildNodes(graph, layout);
	return result;
}

beforeEach(() => vi.stubGlobal('window', { devicePixelRatio: 1 }));
afterEach(() => vi.unstubAllGlobals());

describe('automatic radial labels', () => {
	it('gives even a small folder priority over a highly connected note at the same position', () => {
		const r = renderer([
			{ node: node('Hub', 'note', { linkCount: 100000, backlinkCount: 100000 }), x: 0 },
			{ node: node('Folder', 'folder', { depth: 8 }), x: 0 },
		]);
		r.setView(0, 0, 0.01);
		expect([...r.labelElements.keys()]).toEqual(['Folder']);
	});

	it('shows readable folder and note names below the former absolute zoom cutoff', () => {
		const r = renderer([
			{ node: node('Folder', 'folder'), x: -200000 },
			{ node: node('Note'), x: 200000 },
		]);
		r.setView(0, 0, 0.001);
		expect([...r.labelElements.keys()]).toEqual(['Folder', 'Note']);
		expect(Number(r.labelElements.get('Folder')!.style.opacity)).toBeGreaterThan(Number(r.labelElements.get('Note')!.style.opacity));
	});

	it('reveals notes after folders as zoom creates room, and hides them again when zooming out', () => {
		const r = renderer([
			{ node: node('Folder', 'folder'), x: 0 },
			{ node: node('Note'), x: 1200 },
		]);
		r.setView(0, 0, 0.01);
		expect([...r.labelElements.keys()]).toEqual(['Folder']);
		r.setView(0, 0, 0.1);
		expect([...r.labelElements.keys()]).toEqual(['Folder', 'Note']);
		r.setView(0, 0, 0.01);
		expect([...r.labelElements.keys()]).toEqual(['Folder']);
	});

	it('keeps folder priority when the automatic label budget is exhausted', () => {
		const folders = Array.from({ length: 40 }, (_, i) => ({
			node: node(`F${i}`, 'folder'), x: ((i % 5) * 100 - 200) / 0.001, y: (Math.floor(i / 5) * 50 - 200) / 0.001,
		}));
		const r = renderer([{ node: node('Hub', 'note', { linkCount: 100000 }), x: 0, y: 300000 }, ...folders], { width: 600, height: 600 });
		r.setView(0, 0, 0.001);
		expect(r.labelElements.size).toBeGreaterThan(0);
		expect(r.labelElements.size).toBeLessThan(folders.length);
		expect(r.labelElements.has('Hub')).toBe(false);
	});

	it('reserves space for active and pinned names even when the two overlap', () => {
		const r = renderer([
			{ node: node('Folder', 'folder'), x: 0 },
			{ node: node('Hovered'), x: 0 },
			{ node: node('Pinned'), x: 1000 },
		]);
		r.active.activeNodeId = 'Hovered';
		r.active.pinnedNodeIds.add('Pinned');
		r.setView(0, 0, 0.001);
		expect([...r.labelElements.keys()].sort()).toEqual(['Hovered', 'Pinned']);
		r.setView(0, 0, 0.1);
		expect([...r.labelElements.keys()].sort()).toEqual(['Hovered', 'Pinned']);
	});

	it.each(['auto', 'hover'] as const)('shows five overlapping highlights and hides a separate group of six in %s mode', (mode) => {
		const labels = Array.from({ length: 11 }, (_, i) => ({
			node: node(`Item${i}`, 'note', { title: `A long name spanning multiple grid cells ${i}` }),
			x: i < 5 ? -260 : 260,
		}));
		const r = renderer([
			...labels,
			{ node: node('Root', 'folder'), x: -260 },
			{ node: node('Focus'), x: -260 },
			{ node: node('Ordinary'), x: 260 },
		], { rootId: 'Root', focusId: 'Focus' });
		for (const { node } of labels) r.active.labelNodes.add(node.id);
		r.active.activeNodeId = 'Item0';
		r.updateLabels(mode);
		expect([...r.labelElements.keys()].sort()).toEqual(['Item0', 'Item1', 'Item2', 'Item3', 'Item4']);
		expect(r.labelElements.get('Item0')!.className).toContain('is-active');
		r.active.activeNodeId = 'Item6';
		r.updateLabels(mode);
		expect([...r.labelElements.keys()].sort()).toEqual(['Item0', 'Item1', 'Item2', 'Item3', 'Item4', 'Item6']);
		expect(r.labelElements.get('Item0')!.className).not.toContain('is-active');
		expect(r.labelElements.get('Item6')!.className).toContain('is-active');
	});

	it('hides a chain of overlapping names together and rechecks it on zoom', () => {
		// Only immediate neighbors overlap at 1x. The chain extends beyond the sixth name.
		const labels = Array.from({ length: 9 }, (_, i) => ({ node: node(`Item${i}`, 'note', { title: 'ABCD' }), x: i * 28 }));
		const r = renderer(labels);
		for (const { node } of labels) r.active.labelNodes.add(node.id);
		r.updateLabels('hover');
		expect(r.labelElements.size).toBe(0);
		r.setView(0, 0, 2);
		expect(r.labelElements.size).toBe(9);
		r.setView(0, 0, 1);
		expect(r.labelElements.size).toBe(0);
	});

	it('gives the highlighted name priority over unrelated root and focus names in hover-only mode', () => {
		const r = renderer([
			{ node: node('Folder', 'folder'), x: 0 },
			{ node: node('Root', 'folder'), x: -10000 },
			{ node: node('Focus'), x: 10000 },
			{ node: node('Related'), x: 0 },
		], { rootId: 'Root', focusId: 'Focus' });
		r.active.labelNodes.add('Related');
		r.updateLabels('hover');
		r.setView(500, 0, 0.001);
		r.resize(900, 700);
		expect([...r.labelElements.keys()]).toEqual(['Related']);
		r.setView(500, 0, 0.01);
		expect([...r.labelElements.keys()].sort()).toEqual(['Focus', 'Related', 'Root']);
	});

	it('replaces ordinary labels with highlighted ones and restores them at the same zoom', () => {
		const r = renderer([
			{ node: node('Folder', 'folder'), x: 0 },
			{ node: node('Focus'), x: 12000 },
			{ node: node('Active'), x: 0 },
			{ node: node('Parent'), x: 12000 },
		], { focusId: 'Focus' });
		r.setView(0, 0, 0.01);
		const normal = [...r.labelElements.keys()].sort();
		expect(normal).toEqual(['Focus', 'Folder']);
		r.active.activeNodeId = 'Active';
		r.active.labelNodes.add('Parent');
		r.active.dimOthers = true;
		r.updateLabels();
		expect([...r.labelElements.keys()].sort()).toEqual(['Active', 'Parent']);
		r.active = emptyActiveState();
		r.updateLabels();
		expect([...r.labelElements.keys()].sort()).toEqual(normal);
	});

	it('reuses font widths across pan, zoom and hover, then refreshes them on a style change', () => {
		// A wider font joins two independent groups of three.
		const labels = Array.from({ length: 6 }, (_, i) => ({
			node: node(`Item${i}`, 'note', { title: i < 3 ? 'iiiiiiii' : 'llllllll' }), x: i < 3 ? 0 : 3600,
		}));
		const r = renderer(labels);
		let width = 3;
		const measureText = vi.fn(() => ({ width }));
		const ownerDocument = {
			defaultView: { getComputedStyle: () => ({ fontFamily: 'sans-serif', getPropertyValue: () => '' }) },
			createElement: () => ({ getContext: () => ({ measureText }) }),
		};
		Object.assign(r, { labelRoot: { ownerDocument, createDiv: () => new TestLabel() } });
		const highlighted = { ...emptyActiveState(), hasActive: true, labelNodes: new Set(labels.map(({ node }) => node.id)) };
		r.active = highlighted;
		r.setView(0, 0, 0.01);
		expect(r.labelElements.size).toBe(6);
		const measured = measureText.mock.calls.length;
		expect(measured).toBeGreaterThan(0);
		r.setView(10, 0, 0.01);
		r.setView(10, 0, 0.011);
		r.active = emptyActiveState();
		r.updateLabels();
		r.active = highlighted;
		r.updateLabels();
		expect(r.labelElements.size).toBe(6);
		expect(measureText).toHaveBeenCalledTimes(measured);
		width = 10;
		r.refreshLabelStyle();
		expect(r.labelElements.size).toBe(0);
		r.setView(0, 0, 0.1);
		expect(r.labelElements.size).toBe(6);
	});

	it('does not let offscreen or unrevealed folders suppress a visible note', () => {
		const r = renderer([
			{ node: node('Offscreen', 'folder'), x: -1000000 },
			{ node: node('Unrevealed', 'folder', { depth: 3 }), x: 0 },
			{ node: node('Note'), x: 0 },
		], { depthLimit: 1 });
		r.setView(0, 0, 0.001);
		expect([...r.labelElements.keys()]).toEqual(['Note']);
		r.setView(-1000000, 0, 0.001);
		expect([...r.labelElements.keys()]).toEqual(['Offscreen']);
	});
});

describe('label placement', () => {
	it('detects overlaps across grid boundaries, including partially offscreen labels', () => {
		const occupied = new RadialLabelOccupancy();
		occupied.add({ minX: -20, maxX: 140, minY: -20, maxY: 140 });
		expect(occupied.intersects({ minX: -30, maxX: -10, minY: -30, maxY: -10 })).toBe(true);
		expect(occupied.intersects({ minX: 130, maxX: 160, minY: 130, maxY: 160 })).toBe(true);
		expect(occupied.intersects({ minX: 141, maxX: 160, minY: 141, maxY: 160 })).toBe(false);
	});

	it('reserves multiple lines for long English and Chinese names', () => {
		for (const title of ['A long folder name with multiple words', '这是一个需要换行显示的文件夹名称']) {
			const bounds = radialLabelBounds(title, 0, 0, 12, 80, 4);
			expect(bounds.maxX - bounds.minX).toBeLessThanOrEqual(80 + 14);
			expect(bounds.maxY - bounds.minY).toBeGreaterThan(12 * 1.17 * 2);
			const occupied = new RadialLabelOccupancy();
			occupied.add(bounds);
			expect(occupied.intersects(radialLabelBounds('Next', 0, 24, 12, 80, 4))).toBe(true);
		}
	});
});
