export interface RadialActiveState {
	hasActive: boolean;
	dimOthers: boolean;
	activeNodeId: string | null;
	activeLinkId: string | null;
	relatedNodes: Set<string>;
	highlightedEdges: Set<string>;
	labelNodes: Set<string>;
	pinnedNodeIds: Set<string>;
}

export function emptyActiveState(): RadialActiveState {
	return {
		hasActive: false,
		dimOthers: false,
		activeNodeId: null,
		activeLinkId: null,
		relatedNodes: new Set(),
		highlightedEdges: new Set(),
		labelNodes: new Set(),
		pinnedNodeIds: new Set(),
	};
}
