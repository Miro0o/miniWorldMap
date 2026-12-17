import { Color } from 'three';
import type { WorldNode, WorldEdge } from '../world/types';

export type RadialResolvedScheme = 'day' | 'night';
export type RadialEdgeHighlightKind = 'hierarchy' | 'note-link' | 'outside-link' | 'unresolved-link';
export type RadialNodeColorKind = 'root' | 'folder' | 'folder-note' | 'note' | 'outside-group' | 'outside-note' | 'unresolved';
export type RadialNodeShapeKind = 'root-ring' | 'folder-outline' | 'folder-note-solid' | 'note-dot' | 'outside-diamond' | 'outside-ring' | 'unresolved-cross';

export interface RadialPalette {
	bg: string;
	ring: string;
	tree: string;
	link: string;
	externalGroup: string;
	externalNote: string;
	externalLink: string;
	unresolved: string;
	unresolvedLink: string;
	highlightHierarchy: string;
	highlightNoteLink: string;
	highlightOutsideLink: string;
	highlightUnresolvedLink: string;
	folder: string;
	folderMeta: string;
	note: string;
	root: string;
	ringOpacity: number;
	treeOpacity: number;
	linkOpacity: number;
	externalLinkOpacity: number;
	highlightOpacity: number;
	nodeScale: number;
	maxLabels: number;
}

export const PALETTES: Record<RadialResolvedScheme, RadialPalette> = {
	day: {
		bg: '#f8fafc',
		ring: '#aeb7c5',
		tree: '#5679a6',
		link: '#8c7da5',
		externalGroup: '#8b70c2',
		externalNote: '#e99a2f',
		externalLink: '#a78350',
		unresolved: '#d66376',
		unresolvedLink: '#af7883',
		highlightHierarchy: '#1e4b91',
		highlightNoteLink: '#805087',
		highlightOutsideLink: '#916016',
		highlightUnresolvedLink: '#ab485f',
		folder: '#788395',
		folderMeta: '#4479de',
		note: '#8a79cf',
		root: '#3568d4',
		ringOpacity: 0.22,
		treeOpacity: 0.7,
		linkOpacity: 0.34,
		externalLinkOpacity: 0.34,
		highlightOpacity: 0.98,
		nodeScale: 0.32,
		maxLabels: 170,
	},
	night: {
		bg: '#10131a',
		ring: '#4d586f',
		tree: '#8fafd6',
		link: '#8d7aa9',
		externalGroup: '#c2abe7',
		externalNote: '#ffc064',
		externalLink: '#b29368',
		unresolved: '#f493a3',
		unresolvedLink: '#ba8795',
		highlightHierarchy: '#c1d6f2',
		highlightNoteLink: '#ab92ca',
		highlightOutsideLink: '#cba877',
		highlightUnresolvedLink: '#d2a0ac',
		folder: '#b2bac7',
		folderMeta: '#82aaff',
		note: '#c8baf2',
		root: '#82a1ff',
		ringOpacity: 0.25,
		treeOpacity: 0.59,
		linkOpacity: 0.36,
		externalLinkOpacity: 0.36,
		highlightOpacity: 0.98,
		nodeScale: 0.32,
		maxLabels: 300,
	},
};

export function radialFallbackBackground(scheme: RadialResolvedScheme): string {
	return PALETTES[scheme].bg;
}

export function nodeColors(palette: RadialPalette): Record<RadialNodeColorKind, Color> {
	return {
		root: new Color(palette.root),
		folder: new Color(palette.folder),
		'folder-note': new Color(palette.folderMeta),
		note: new Color(palette.note),
		'outside-group': new Color(palette.externalGroup),
		'outside-note': new Color(palette.externalNote),
		unresolved: new Color(palette.unresolved),
	};
}

export function radialNodeColorKind(node: WorldNode, rootId: string): RadialNodeColorKind {
	if (node.id === rootId) return 'root';
	if (node.type === 'unresolved') return 'unresolved';
	if (node.externalProxy) return 'outside-note';
	if (node.type === 'external') return 'outside-group';
	if (node.type === 'folder' && node.representativeFile) return 'folder-note';
	if (node.type === 'folder') return 'folder';
	return 'note';
}


export function radialNodeShapeKind(node: WorldNode, rootId: string): RadialNodeShapeKind {
	return nodeShapeKind(radialNodeColorKind(node, rootId));
}

export function nodeShapeKind(kind: RadialNodeColorKind): RadialNodeShapeKind {
	if (kind === 'folder') return 'folder-outline';
	if (kind === 'folder-note') return 'folder-note-solid';
	if (kind === 'root') return 'root-ring';
	if (kind === 'outside-group') return 'outside-diamond';
	if (kind === 'outside-note') return 'outside-ring';
	if (kind === 'unresolved') return 'unresolved-cross';
	return 'note-dot';
}

export function nodeShapeCode(shape: RadialNodeShapeKind): number {
	if (shape === 'folder-outline') return 1;
	if (shape === 'folder-note-solid') return 2;
	if (shape === 'root-ring') return 3;
	if (shape === 'outside-diamond') return 4;
	if (shape === 'outside-ring') return 5;
	if (shape === 'unresolved-cross') return 6;
	return 0;
}

export function nodeShapeScale(kind: RadialNodeColorKind): number {
	if (kind === 'root') return 1.3;
	if (kind === 'folder' || kind === 'folder-note') return 1.18;
	if (kind === 'outside-group' || kind === 'outside-note' || kind === 'unresolved') return 1.12;
	return 1;
}

export function edgeColor(edge: WorldEdge, kind: 'hierarchy' | 'links', palette: RadialPalette): Color {
	if (edge.unresolvedCount) return new Color(palette.unresolvedLink);
	if (edge.externalCount) return new Color(kind === 'links' ? palette.externalLink : palette.externalGroup);
	return new Color(kind === 'hierarchy' ? palette.tree : palette.link);
}

export function radialEdgeHighlightKind(edge: WorldEdge): RadialEdgeHighlightKind {
	if (edge.unresolvedCount || edge.type === 'unresolved-link') return 'unresolved-link';
	if (edge.externalCount || edge.type === 'external-hierarchy') return 'outside-link';
	if (edge.type === 'hierarchy') return 'hierarchy';
	return 'note-link';
}
