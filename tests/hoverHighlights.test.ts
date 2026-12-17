import { describe, expect, it } from 'vitest';
import { Radial2DController } from '../src/view/Radial2DController';
import { createHighlightIndex } from '../src/view/radialHighlights';
import type { RadialActiveState } from '../src/render/RadialRenderer';
import { makePoint } from '../src/layout/radial/geometry';
import { RadialLabelPlanner } from '../src/render/radialLabelPlacement';
import { PALETTES } from '../src/render/radialAppearance';
import { completeGraph } from './helpers/radialFixtures';
import { combineHoverHighlights, type HierarchyHighlightMode, mergeSettings } from '../src/settings';
import { hoverModeLabel } from '../src/i18n';

const graph = completeGraph(['A/B/B.md', 'A/B/Direct.md', 'A/B/Deep/Leaf.md', 'Other.md'].map((path) => ({
	path, basename: path.split('/').pop()!.replace('.md', ''), kind: 'note',
})), '', { 'A/B/B.md': { 'Other.md': 1 } });
const scopes: [HierarchyHighlightMode | null, [string, string][]][] = [
	[null, []],
	['hierarchy-parents', [['', 'A'], ['A', 'A/B']]],
	['hierarchy-direct-children', [['A/B', 'A/B/Direct.md'], ['A/B', 'A/B/Deep']]],
	['hierarchy-descendants', [['A/B', 'A/B/Direct.md'], ['A/B', 'A/B/Deep'], ['A/B/Deep', 'A/B/Deep/Leaf.md']]],
	['hierarchy-parents-direct', [['', 'A'], ['A', 'A/B'], ['A/B', 'A/B/Direct.md'], ['A/B', 'A/B/Deep']]],
	['hierarchy-all', [['', 'A'], ['A', 'A/B'], ['A/B', 'A/B/Direct.md'], ['A/B', 'A/B/Deep'], ['A/B/Deep', 'A/B/Deep/Leaf.md']]],
];

function controller(mode: string, nodeId: string | null = 'A/B', source = graph) {
	return Object.assign(Object.create(Radial2DController.prototype), {
		graph: source, highlightIndex: createHighlightIndex(source), state: { hoverHighlightMode: mode },
		hoverNodeId: nodeId, selectedNodeId: null, hoverLink: null, selectedLink: null,
		pinnedPaths: [] as { kind: string; nodeId: string; mode: string; active: boolean; groupIds: string[] }[], pinGroups: [],
	}) as {
		resolveActiveState(): RadialActiveState;
		hoverNodeId: string | null;
		selectedNodeId: string | null;
		pinnedPaths: { kind: string; nodeId: string; mode: string; active: boolean; groupIds: string[] }[];
	};
}

describe('2D highlight labels', () => {
	const view = { width: 1440, height: 900, centerX: 0, centerY: 0, rotation: 0 };
	const offsets = new Map([['', -600], ['A', -400], ['A/B', -200], ['A/B/Direct.md', 100],
		['A/B/Deep', 200], ['A/B/Deep/Leaf.md', 500], ['Other.md', 620]]);
	const positions = new Map(graph.nodes.map((node) => [node.id, makePoint(offsets.get(node.id)!, 0, node.depth, 6, false)]));

	it.each(['auto', 'hover'] as const)('shows a readable path beside a dense subtree at overview scale in %s mode', (mode) => {
		const branch = completeGraph(Array.from({ length: 7 }, (_, i) => ({
			path: `A/B/Child${i}.md`, basename: `Child${i}`, kind: 'note',
		})));
		const points = new Map(branch.nodes.map((node) => [node.id, makePoint(8000, 0, node.depth, 6, false)]));
		// Two 9.5px names fit on lines 14px apart, even though their usual spacing would overlap.
		points.set('', makePoint(-6000, 0, 0, 6, false));
		points.set('A', makePoint(0, 0, 1, 6, false));
		points.set('A/B', makePoint(1400, -Math.PI / 2, 2, 6, false));
		points.set('A/B/Child6.md', makePoint(15000, 0, 3, 6, false));
		const planner = new RadialLabelPlanner(branch, points, branch.nodes);
		const c = controller('hierarchy-all', 'A/B', branch);
		const names = () => planner.plan({ ...view, zoom: 0.01 }, c.resolveActiveState(), mode, PALETTES.day)
			.map((item) => item.node.id).sort();
		const readable = ['', 'A', 'A/B', 'A/B/Child6.md'];
		expect(names()).toEqual(readable);
		c.selectedNodeId = c.hoverNodeId;
		c.hoverNodeId = null;
		expect(names()).toEqual(readable);
		expect(c.resolveActiveState().highlightedEdges.size).toBe(9);
	});

	it.each(['auto', 'hover'] as const)('keeps small overlaps visible after click and pointer leave in %s mode', (mode) => {
		const planner = new RadialLabelPlanner(graph, positions, graph.nodes);
		const c = controller('hierarchy-all');
		const active = c.resolveActiveState();
		const labels = (zoom: number) => planner.plan({ ...view, zoom }, c.resolveActiveState(), mode, PALETTES.night)
			.filter((item) => active.relatedNodes.has(item.node.id)).map((item) => item.node.id).sort();
		const all = [...active.relatedNodes].sort();
		expect(labels(0.001)).toEqual(['A/B']);
		expect(labels(0.22)).toEqual(all);
		c.selectedNodeId = c.hoverNodeId;
		expect(labels(0.001)).toEqual(['A/B']);
		expect(labels(0.22)).toEqual(all);
		c.hoverNodeId = null;
		expect(labels(0.22)).toEqual(all);
		expect(c.resolveActiveState()).toBe(active);
		expect(labels(0.001)).toEqual(['A/B']);
		expect(labels(0.22)).toEqual(all);
		expect(active.highlightedEdges.size).toBe(5);
	});

	it('keeps the hovered name above a crowded pinned branch and restores the selection on leave', () => {
		const planner = new RadialLabelPlanner(graph, positions, graph.nodes);
		const c = controller('none', null);
		c.pinnedPaths.push({ kind: 'node', nodeId: 'A/B', mode: 'hierarchy-all', active: true, groupIds: [] });
		const names = () => planner.plan({ ...view, zoom: 0.001 }, c.resolveActiveState(), 'hover', PALETTES.day)
			.map((item) => item.node.id);
		expect(names()).toEqual([]);
		c.selectedNodeId = 'A/B/Direct.md';
		expect(names()).toEqual(['A/B/Direct.md']);
		c.hoverNodeId = '';
		expect(names()).toEqual(['']);
		c.hoverNodeId = null;
		expect(names()).toEqual(['A/B/Direct.md']);
		c.selectedNodeId = null;
		expect(names()).toEqual([]);
	});

	it('moves the active name above a node at the bottom edge and lets it leave the viewport with the node', () => {
		const points = new Map(positions);
		points.set('A/B', { ...points.get('A/B')!, x: 719, y: -449 });
		const planner = new RadialLabelPlanner(graph, points, graph.nodes);
		const active = controller('none').resolveActiveState();
		const current = (centerY: number) => planner.plan({ ...view, centerY, zoom: 1 }, active, 'hover', PALETTES.day)
			.find((label) => label.active);
		const edge = current(0)!;
		expect(edge.node.id).toBe('A/B');
		expect(edge.y + edge.fontSize * 1.17).toBeLessThan(view.height);
		expect(edge.x).toBeLessThan(view.width - 1);
		expect(current(200)).toBeUndefined();
	});

	it('ignores unrevealed descendants and keeps automatic names out of a crowded branch', () => {
		const points = new Map(graph.nodes.map((node) => [node.id, makePoint(0, 0, node.depth, 6, false)]));
		const planner = new RadialLabelPlanner(graph, points, graph.nodes);
		const active = controller('hierarchy-all').resolveActiveState();
		const atDepth = (depth: number) => planner.plan({ ...view, zoom: 1 }, active, 'auto', PALETTES.day, depth)
			.map((item) => item.node.id).sort();
		const five = ['', 'A', 'A/B', 'A/B/Deep', 'A/B/Direct.md'];
		expect(atDepth(3)).toEqual(five);
		expect(atDepth(4)).toEqual(['A/B']);
		expect(atDepth(3)).toEqual(five);
	});

	it('checks ancestors, pins, link endpoints and the active node for collisions too', () => {
		const planner = new RadialLabelPlanner(graph, positions, graph.nodes);
		const c = controller('note-links+hierarchy-parents');
		c.pinnedPaths.push({ kind: 'node', nodeId: 'A/B/Deep', mode: 'hierarchy-descendants', active: true, groupIds: [] });
		const active = c.resolveActiveState();
		const labels = (zoom: number) => planner.plan({ ...view, zoom }, active, 'hover', PALETTES.day)
			.map((item) => item.node.id).sort();
		expect(labels(0.001)).toEqual(['A/B']);
		expect(labels(1)).toEqual(['', 'A', 'A/B', 'A/B/Deep', 'A/B/Deep/Leaf.md', 'Other.md']);
		expect(active.pinnedNodeIds.has('A/B/Deep')).toBe(true);
		expect(active.highlightedEdges.size).toBe(4);
	});
});

describe('independent hover highlights', () => {
	it.each(scopes)('applies scope %s with note links independently on or off', (scope, pairs) => {
		for (const noteLinks of [false, true]) {
			const active = controller(combineHoverHighlights(noteLinks, scope)).resolveActiveState();
			const hierarchy = graph.hierarchyEdges.filter((edge) => pairs.some(([a, b]) => edge.source === a && edge.target === b));
			expect(hierarchy).toHaveLength(pairs.length);
			const notes = [...graph.linkEdges, ...graph.hoverLinkEdges].filter((edge) => edge.source === 'A/B' || edge.target === 'A/B');
			expect(notes.length).toBeGreaterThan(0);
			const expected = [...hierarchy, ...(noteLinks ? notes : [])];
			expect(active.highlightedEdges).toEqual(new Set(expected.map((edge) => edge.id)));
			expect(active.relatedNodes).toEqual(new Set(['A/B', ...expected.flatMap((edge) => [edge.source, edge.target])]));
		}
	});

	it('retains the combined scope of a pin after hover highlighting is turned off', () => {
		const combined = 'note-links+hierarchy-parents';
		const view = controller('none', null);
		view.pinnedPaths.push({ kind: 'node', nodeId: 'A/B', mode: combined, active: true, groupIds: [] });
		expect(view.resolveActiveState().highlightedEdges).toEqual(controller(combined).resolveActiveState().highlightedEdges);
		expect(hoverModeLabel('en', combined)).toBe('Note links + Parents');
		expect(hoverModeLabel('zh', combined)).toBe('笔记链接 + 父级');
	});

	it('highlights the direct children of the vault root', () => {
		const active = controller('hierarchy-direct-children', '').resolveActiveState();
		expect(active.highlightedEdges).toEqual(new Set(graph.hierarchyEdges.filter((edge) => edge.source === '').map((edge) => edge.id)));
		expect(active.hasActive).toBe(true);
	});

	it('renders two independent checkboxes and retains the disabled hierarchy scope', () => {
		const settings = mergeSettings({ radial: { hoverHighlightMode: 'note-links+hierarchy-parents' } });
		const toggles = new Map<string, { value: boolean; change(value: boolean): void }>();
		let select: { value: string; disabled: boolean; change(value: HierarchyHighlightMode): void };
		const host = { createEl: () => host, createDiv: () => host };
		const view = Object.assign(Object.create(Radial2DController.prototype), {
			settings, state: { hoverHighlightMode: settings.radial.hoverHighlightMode },
			toggle(_parent: unknown, label: string, value: boolean, change: (value: boolean) => void) { toggles.set(label, { value, change }); },
			select(_parent: unknown, _label: string, value: string, _options: unknown, change: (value: HierarchyHighlightMode) => void, _title: string, disabled: boolean) { select = { value, disabled, change }; },
			saveSoon() {}, renderPanel() {}, rebuild() {}, pinnedPathsNeedHoverLinks: () => false,
		}) as { renderHoverControls(parent: HTMLElement): void };
		const render = () => view.renderHoverControls(host as unknown as HTMLElement);
		render();
		expect(toggles.get('Note links')!.value).toBe(true);
		expect(toggles.get('Hierarchy links')!.value).toBe(true);
		toggles.get('Hierarchy links')!.change(false);
		render();
		expect(settings.radial.hoverHighlightMode).toBe('note-links');
		expect(select!.disabled).toBe(true);
		expect(select!.value).toBe('hierarchy-parents');
		toggles.get('Hierarchy links')!.change(true);
		render();
		select!.change('hierarchy-direct-children');
		expect(settings.radial.hoverHighlightMode).toBe('note-links+hierarchy-direct-children');
		toggles.get('Note links')!.change(false);
		expect(settings.radial.hoverHighlightMode).toBe('hierarchy-direct-children');
	});
});
