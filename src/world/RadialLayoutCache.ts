import type { RadialLayout, RadialLayoutOptions } from '../layout/radial/types';
import type { VisibleWorldGraph } from './types';

/** A view retains its last two layouts across controller/mode changes.
 * Compare every layout input after refreshing metadata. The graph's lookup
 * map normally indexes the very same nodes that are already in the array.
 * Copies isolate the cache from renderer animation and caller mutations.
 */
export class RadialLayoutCache {
	private entries = new Map<string, RadialLayout>();

	key(graph: VisibleWorldGraph, options: RadialLayoutOptions): string {
		const { rootId, nodes, nodesById, hierarchyEdges, linkEdges } = graph;
		const indexed = nodesById.size === nodes.length && nodes.every((node) => nodesById.get(node.id) === node);
		return JSON.stringify([rootId, nodes, indexed ? null : [...nodesById], hierarchyEdges, linkEdges, options]);
	}

	get(key: string): RadialLayout | undefined {
		const layout = this.entries.get(key);
		if (!layout) return undefined;
		this.entries.delete(key);
		this.entries.set(key, layout);
		return copyLayout(layout);
	}

	set(key: string, layout: RadialLayout): void {
		this.entries.delete(key);
		this.entries.set(key, copyLayout(layout));
		while (this.entries.size > 2) this.entries.delete(this.entries.keys().next().value!);
	}

	clear(): void {
		this.entries.clear();
	}
}

// All point, ring and route fields are scalars. Copy each record directly
// to avoid serializing the entire map again on the worker's return path.
function copyLayout(layout: RadialLayout): RadialLayout {
	const positions: RadialLayout['positions'] = new Map();
	const routes: RadialLayout['routes'] = new Map();
	for (const [id, point] of layout.positions) positions.set(id, { ...point });
	for (const [id, route] of layout.routes) routes.set(id, { ...route });
	return { ...layout, positions, routes, rings: layout.rings.map((ring) => ({ ...ring })), bounds: { ...layout.bounds } };
}
