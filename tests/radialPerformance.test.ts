import { describe, expect, it, vi } from 'vitest';
import { makePoint } from '../src/layout/radial/geometry';
import type { RadialLayout } from '../src/layout/radial/types';
import { RadialHighlightMesh, type EdgeVisual } from '../src/render/RadialHighlightMesh';
import { RadialRingGuides } from '../src/render/RadialRingGuides';
import { PALETTES } from '../src/render/radialAppearance';
import { RadialLabelPlanner } from '../src/render/radialLabelPlacement';
import { createHighlightIndex } from '../src/view/radialHighlights';
import { completeGraph } from './helpers/radialFixtures';

const view = { width: 1440, height: 900, centerX: 0, centerY: 0, zoom: 1, rotation: 0 };

describe('dense 2D selections', () => {
	it('keeps every route and the active name in a crowded selection in both label modes', () => {
		const graph = completeGraph(Array.from({ length: 3200 }, (_, i) => ({
			path: `A/B/Group ${i % 16}/Note ${i}.md`, basename: `Note ${i}`, kind: 'note',
		})));
		const index = createHighlightIndex(graph);
		const state = index.resolve('A/B', null, 'hierarchy-all', [], []);
		expect(graph.nodes.length).toBeGreaterThan(3200);
		expect(state.labelNodes).toEqual(new Set(graph.nodesById.keys()));
		expect(state.highlightedEdges).toEqual(new Set(graph.hierarchyEdges.map((edge) => edge.id)));
		expect(state.relatedNodes).toEqual(state.labelNodes);
		const positions = new Map(graph.nodes.map((node, i) => [node.id, {
			...makePoint(0, 0, node.depth, 6, false),
			x: (i % 80) * 180 - 7100,
			y: Math.floor(i / 80) * 40 - 800,
		}]));
		const planner = new RadialLabelPlanner(graph, positions, graph.nodes);
		for (const visibility of ['auto', 'hover'] as const) {
			const crowded = planner.plan({ ...view, zoom: 0.00001 }, state, visibility, PALETTES.day);
			expect(crowded.map((label) => label.node.id)).toEqual(['A/B']);
			// Once there is room, direct labels still bypass the automatic label budget.
			const labels = planner.plan({ ...view, width: 14400, height: 1800 }, state, visibility, PALETTES.day);
			expect(labels.length).toBe(graph.nodes.length);
			expect(labels.every((item) => item.direct)).toBe(true);
			expect(new Set(labels.map((item) => item.node.id))).toEqual(state.labelNodes);
		}
		const smaller = index.resolve('A/B', null, 'hierarchy-direct-children', [], []);
		expect(smaller.highlightedEdges.size).toBe(16);
		expect(index.resolve('A/B', null, 'hierarchy-all', [], [])).toBe(state);
	});

	it('resolves pins in their own scopes, rechecking visibility and indexing each link once', () => {
		const graph = completeGraph(['A/B/one.md', 'A/B/two.md', 'C.md'].map((path) => ({
			path, basename: path.split('/').at(-1)!.slice(0, -3), kind: 'note',
		})), '', { 'A/B/one.md': { 'C.md': 1 } });
		const index = createHighlightIndex({ ...graph, hoverLinkEdges: graph.linkEdges });
		expect(index.incidentLinks.get('C.md')).toHaveLength(1);
		const pin = { kind: 'node' as const, nodeId: 'A', mode: 'hierarchy-descendants', active: true, groupIds: ['g'] };
		const group = { id: 'g', visible: true };
		const resolve = () => index.resolve('C.md', null, 'note-links', [pin], [group]);
		const first = resolve();
		expect(first.labelNodes.has('A/B/two.md')).toBe(true);
		group.visible = false;
		expect(resolve().labelNodes).toEqual(new Set(['C.md', 'A/B/one.md']));
		group.visible = true;
		expect(resolve()).toBe(first);
		pin.active = false;
		expect(resolve().pinnedNodeIds.size).toBe(0);
	});

	it('reuses geometry and color storage on zoom, shrink and clear, and frees old buffers when growing', () => {
		const mesh = new RadialHighlightMesh(PALETTES.night);
		const visuals = new Map<string, EdgeVisual>();
		for (const key of ['a', 'b', 'c']) visuals.set(key, {
			key, depth: 1, edge: { id: key, type: 'hierarchy', source: '', target: key, weight: 1 },
			points: [{ x: 10, y: 0 }, { x: 100, y: 0 }],
		});
		mesh.select(new Set(['a', 'b']), visuals, 1);
		const geometry = mesh.geometry;
		const positions = geometry.getAttribute('position');
		const color = geometry.getAttribute('color');
		const oldWidth = positions.getY(0);
		const dispose = vi.spyOn(geometry, 'dispose');
		expect(geometry.drawRange.count).toBe(12);
		mesh.updateWidth(0.2);
		expect(geometry.getAttribute('position')).toBe(positions);
		expect(positions.getY(0)).toBeGreaterThan(oldWidth);
		expect(geometry.getAttribute('color')).toBe(color);
		mesh.select(new Set(['a']), visuals, 1);
		expect(geometry.drawRange.count).toBe(6);
		mesh.select(new Set(), visuals, 1);
		expect(mesh.visible).toBe(false);
		expect(geometry.drawRange.count).toBe(0);
		expect(dispose).not.toHaveBeenCalled();
		mesh.select(new Set(visuals.keys()), visuals, 1);
		expect(dispose).toHaveBeenCalledOnce();
		expect(mesh.geometry.drawRange.count).toBe(18);
		mesh.geometry.dispose();
		mesh.material.dispose();
	});

	it('tessellates only visible ring arcs, independent of world-coordinate magnitude', () => {
		const guide = new RadialRingGuides(PALETTES.day);
		const layout = { rings: [{ depth: 2, radius: 1e9 }], centerX: 0, centerY: 0 } as RadialLayout;
		guide.update(layout, view, Infinity);
		expect(guide.visible).toBe(false);
		guide.update(layout, { ...view, centerX: 1e9 }, Infinity);
		expect(guide.visible).toBe(true);
		expect(guide.geometry.drawRange.count).toBeLessThan(100);
		guide.update(layout, { ...view, zoom: 4e-7 }, Infinity);
		expect(guide.geometry.drawRange.count).toBeLessThan(500);
		guide.update(layout, { ...view, zoom: 4e-7 }, 1);
		expect(guide.visible).toBe(false);
		guide.geometry.dispose();
		guide.material.dispose();
	});
});
