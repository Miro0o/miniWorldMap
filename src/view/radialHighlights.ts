import { hoverHierarchyMode, hoverHighlightsNoteLinks, normalizeHoverHighlightMode, type HoverHighlightMode } from '../settings';
import { emptyActiveState, type RadialActiveState } from '../world/radialActiveState';
import type { VisibleWorldGraph, WorldEdge } from '../world/types';
import { indexIncidentEdges } from '../world/edgeIndex';
import { isPinnedRouteVisible, type PinRouteIdentity } from './pinRoutes';

type Pin = PinRouteIdentity & { active: boolean; groupIds: readonly string[] };
type Group = { id: string; visible: boolean };

function includeNode(state: RadialActiveState, id: string): void {
	state.relatedNodes.add(id);
	state.labelNodes.add(id);
}

function includeEdge(state: RadialActiveState, edge: WorldEdge): void {
	state.highlightedEdges.add(edge.id);
	includeNode(state, edge.source);
	includeNode(state, edge.target);
}

interface Selection {
	mode: HoverHighlightMode;
	pins: readonly Pin[];
	state: RadialActiveState;
}

/** One immutable graph per index. Pin route identities never change, but their
 * visibility can change in place. Cache only the last two effective selections
 * so leaving a hover can immediately restore the clicked branch. */
export class HighlightIndex {
	readonly incidentLinks: Map<string, WorldEdge[]>;
	readonly parentByChild = new Map<string, WorldEdge>();
	readonly childrenByParent = new Map<string, WorldEdge[]>();
	private readonly links = new Map<string, WorldEdge>();
	private recent: Selection[] = [];

	constructor(private readonly graph: VisibleWorldGraph) {
		for (const edge of graph.hierarchyEdges) {
			this.parentByChild.set(edge.target, edge);
			const list = this.childrenByParent.get(edge.source);
			if (list) list.push(edge);
			else this.childrenByParent.set(edge.source, [edge]);
		}
		for (const edge of graph.linkEdges) this.links.set(edge.id, edge);
		for (const edge of graph.hoverLinkEdges) this.links.set(edge.id, edge);
		this.incidentLinks = indexIncidentEdges([...this.links.values()]);
	}

	findLink(pin: PinRouteIdentity): WorldEdge | null {
		if (pin.kind !== 'link') return null;
		const match = pin.edgeId && this.links.get(pin.edgeId);
		if (match) return match;
		return this.incidentLinks.get(pin.source ?? '')?.find((edge) =>
			edge.source === pin.source && edge.target === pin.target) ?? null;
	}

	resolve(nodeId: string | null, link: WorldEdge | null, mode: HoverHighlightMode,
		pins: readonly Pin[], groups: readonly Group[]): RadialActiveState {
		const visible = pins.filter((pin) => isPinnedRouteVisible(pin, groups));
		const cached = this.recent.find((item) => item.state.activeNodeId === nodeId
			&& item.state.activeLinkId === (link?.id ?? null) && item.mode === mode
			&& item.pins.length === visible.length && item.pins.every((pin, i) => pin === visible[i]));
		if (cached) {
			if (this.recent[0] !== cached) this.recent.reverse();
			return cached.state;
		}

		const state = emptyActiveState();
		state.activeNodeId = nodeId;
		state.activeLinkId = link?.id ?? null;
		state.dimOthers = nodeId !== null || Boolean(link);
		state.hasActive = state.dimOthers || visible.length > 0;
		this.includeBranch(state, nodeId, mode, false);
		if (link) includeEdge(state, link);
		for (const pin of visible) {
			if (pin.kind === 'node') {
				this.includeBranch(state, pin.nodeId, normalizeHoverHighlightMode(pin.mode), true);
			} else {
				const edge = this.findLink(pin);
				if (!edge) continue;
				includeEdge(state, edge);
				state.pinnedNodeIds.add(edge.source);
				state.pinnedNodeIds.add(edge.target);
			}
		}
		this.recent.unshift({ mode, pins: visible, state });
		if (this.recent.length > 2) this.recent.pop();
		return state;
	}

	private includeBranch(state: RadialActiveState, id: string | null | undefined, mode: HoverHighlightMode, pinned: boolean): void {
		if (id == null || !this.graph.nodesById.has(id)) return;
		includeNode(state, id);
		if (pinned) state.pinnedNodeIds.add(id);
		if (hoverHighlightsNoteLinks(mode)) {
			for (const edge of this.incidentLinks.get(id) ?? []) includeEdge(state, edge);
		}
		addHierarchyHighlights(this, id, mode, state);
	}
}

export function createHighlightIndex(graph: VisibleWorldGraph): HighlightIndex {
	return new HighlightIndex(graph);
}

export function addHierarchyHighlights(
	index: HighlightIndex,
	nodeId: string,
	mode: HoverHighlightMode,
	state: RadialActiveState,
): void {
	const scope = hoverHierarchyMode(mode);
	if (!scope) return;
	if (scope === 'hierarchy-parents' || scope === 'hierarchy-parents-direct' || scope === 'hierarchy-all') {
		for (let edge = index.parentByChild.get(nodeId); edge; edge = index.parentByChild.get(edge.source)) {
			includeEdge(state, edge);
		}
	}
	if (scope === 'hierarchy-parents') return;
	const recursive = scope === 'hierarchy-descendants' || scope === 'hierarchy-all';
	const stack = [nodeId];
	while (stack.length) {
		for (const edge of index.childrenByParent.get(stack.pop()!) ?? []) {
			includeEdge(state, edge);
			if (recursive && index.childrenByParent.has(edge.target)) stack.push(edge.target);
		}
	}
}
