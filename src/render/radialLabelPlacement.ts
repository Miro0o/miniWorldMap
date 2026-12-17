import type { VisibleWorldGraph, WorldNode } from '../world/types';
import { ROOT_ID } from '../world/types';
import type { RadialPoint } from '../layout/radial/types';
import type { RadialActiveState } from '../world/radialActiveState';
import type { RadialPalette } from './radialAppearance';
import type { LabelVisibility } from '../settings';
import { clampNumber, smoothstep, nodePointSize, nodeScreenScale, nodeVisualPointSize, MIN_RADIAL_ZOOM, MAX_RADIAL_ZOOM } from './radialScale';
import type { SpatialBounds } from './SpatialIndex';
import { RadialTransform, type RadialCameraView } from './radialCamera';

// A cell roughly fits a single line. Taller cells make dense rings scan many
// unrelated rows. Numeric keys avoid allocating strings for every candidate.
const CELL_WIDTH = 96;
const CELL_HEIGHT = 24;
const ROW_STRIDE = 65536;
const MAX_OVERLAPPING_HIGHLIGHTS = 5;

interface LabelBounds extends SpatialBounds {
	highlighted?: boolean;
	crowded?: boolean;
}

/** Screen-space grid rebuilt per frame; dense maps do not require all-pairs label checks. */
export class RadialLabelOccupancy {
	private readonly cells = new Map<number, LabelBounds[]>();
	private readonly group: LabelBounds[] = [];
	private highlightedCount = 0;

	intersects(bounds: SpatialBounds): boolean {
		return this.visit(bounds, 'check');
	}

	/** Called after all direct names are indexed, before placing automatic names. */
	shouldHideDirect(bounds: LabelBounds): boolean {
		if (!bounds.highlighted) return this.visit(bounds, 'checkOthers');
		if (this.highlightedCount <= MAX_OVERLAPPING_HIGHLIGHTS) return false;
		if (bounds.crowded !== undefined) return bounds.crowded;

		// Follow connected overlaps only until the sixth distinct name or a
		// known crowded group. Later searches can stop at any marked member.
		const group = this.group;
		if (group.length > 1) group.length = 1;
		group[0] = bounds;
		let crowded = false;
		for (let i = 0; i < group.length; i++) {
			if (this.visit(group[i]!, 'checkOthers', group)) {
				crowded = true;
				break;
			}
		}
		for (const member of group) member.crowded = crowded;
		return crowded;
	}

	add(bounds: LabelBounds): void {
		if (bounds.highlighted) {
			bounds.crowded = undefined;
			this.highlightedCount++;
		}
		this.visit(bounds, 'add');
	}

	private visit(bounds: LabelBounds, action: 'add' | 'check' | 'checkOthers', group?: LabelBounds[]): boolean {
		const left = Math.floor(bounds.minX / CELL_WIDTH), right = Math.floor(bounds.maxX / CELL_WIDTH);
		const top = Math.floor(bounds.minY / CELL_HEIGHT), bottom = Math.floor(bounds.maxY / CELL_HEIGHT);
		for (let y = top; y <= bottom; y++) {
			for (let x = left; x <= right; x++) {
				const key = y * ROW_STRIDE + x;
				const cell = this.cells.get(key);
				if (action === 'add') {
					if (cell) cell.push(bounds);
					else this.cells.set(key, [bounds]);
				} else if (cell) {
					for (const other of cell) {
						if (action === 'checkOthers' && other === bounds) continue;
						// An unrelated root or focus name yields to the highlighted path.
						if (bounds.highlighted && !other.highlighted) continue;
						if (bounds.minY >= other.maxY || bounds.maxY <= other.minY || bounds.minX >= other.maxX || bounds.maxX <= other.minX) continue;
						if (!group || other.crowded) return true;
						// A wide or wrapped name can occur in several grid cells.
						if (group.includes(other)) continue;
						group.push(other);
						if (group.length > MAX_OVERLAPPING_HIGHLIGHTS) return true;
					}
				}
			}
		}
		return false;
	}
}

export interface RadialLabelFont {
	widths: Float32Array;
	padding: number;
}

/** Conservative text bounds avoid synchronous DOM measurements during wheel/pan events. */
export function radialLabelBounds(title: string, x: number, y: number, fontSize: number, maxWidth: number, padding: number, font?: RadialLabelFont): SpatialBounds {
	const contentWidth = maxWidth - (font?.padding ?? 0);
	let lineWidth = 0;
	let widestLine = 0;
	let lines = 1;
	// The first branch hover can measure thousands of names in one frame.
	// Reuse the glyph widths for wrapping instead of allocating per word.
	const widths: number[] = [];
	// Match normal word wrapping, with anywhere wrapping for names wider than a line.
	for (const word of title.split(/\s+/u)) {
		widths.length = 0;
		let wordWidth = 0;
		for (const char of word) {
			const code = char.charCodeAt(0);
			const width = fontSize * (font?.widths[code] || (code > 0xff || /[MW@%]/u.test(char) ? 1 : 0.65));
			wordWidth += width;
			widths.push(width);
		}
		const space = lineWidth > 0 ? fontSize * (font?.widths[32] || 0.4) : 0;
		if (lineWidth > 0 && lineWidth + space + wordWidth > contentWidth) {
			widestLine = Math.max(widestLine, lineWidth);
			lineWidth = 0;
			lines++;
		} else lineWidth += space;
		if (lineWidth === 0 && wordWidth <= contentWidth) {
			lineWidth = wordWidth;
			continue;
		}
		for (const width of widths) {
			if (lineWidth > 0 && lineWidth + width > contentWidth) {
				widestLine = Math.max(widestLine, lineWidth);
				lineWidth = 0;
				lines++;
			}
			lineWidth += width;
		}
	}
	const halfWidth = Math.min(contentWidth, Math.max(widestLine, lineWidth)) / 2 + 3 + padding;
	return { minX: x - halfWidth, maxX: x + halfWidth, minY: y - padding, maxY: y + lines * fontSize * 1.17 + padding };
}

// Labels intentionally progress faster than geometry zoom so large maps reveal
// their important names without requiring several extra wheel gestures.
const LABEL_REVEAL_ACCELERATION = 2.2;

function labelPriority(node: WorldNode, graph: VisibleWorldGraph): number {
	if (node.id === ROOT_ID || node.id === graph.rootId || node.id === graph.focusId) return 4;
	if (node.type === 'folder') return 3;
	if (node.type === 'external') return 2;
	if (node.type === 'note') return 1;
	return 0;
}

function labelScore(node: WorldNode, point: RadialPoint, graph: VisibleWorldGraph): number {
	const degree = Math.max(0, (node.linkCount || 0) + (node.backlinkCount || 0));
	let score = Math.max(0, point.nodeRadius || 0) * 2.8 + Math.log1p(degree) * 13 + Math.sqrt(degree) * 1.4 - Math.min(34, (node.depth || 0) * 3.2);
	if (node.id === graph.rootId) score += 10000;
	if (node.id === graph.focusId) score += 9000;
	if (node.type === 'folder') {
		score += 32 + Math.log1p(node.noteCount || node.descendantCount || 0) * 8;
		if (node.representativeFile) score += 8;
	} else if (node.type === 'note') {
		score += 10;
	} else if (node.type === 'external' || node.externalProxy) {
		score -= 10;
	} else if (node.type === 'unresolved') {
		score -= 22;
	}
	return score;
}

function zoomLabelStrength(
	node: WorldNode,
	point: RadialPoint,
	zoom: number,
	rank: number,
	denominator: number,
	graph: VisibleWorldGraph,
	width: number,
	height: number,
): number {
	const clampedZoom = clampNumber(zoom, MIN_RADIAL_ZOOM, MAX_RADIAL_ZOOM);
	const revealZoom = labelRevealZoom(clampedZoom);
	const root = node.id === graph.rootId;
	if (root) return 0.68 + smoothstep(0.04, 0.2, revealZoom) * 0.32;
	const degree = Math.max(0, (node.linkCount || 0) + (node.backlinkCount || 0));
	const folder = node.type === 'folder';
	const external = node.type === 'external' || node.externalProxy;
	const unresolved = node.type === 'unresolved';
	const sizeSignal = clampNumber((point.nodeRadius - 4) / 42, 0, 1);
	const degreeSignal = clampNumber(Math.log1p(degree) / Math.log1p(80), 0, 1);
	const salienceSignal = clampNumber(1 - rank / Math.max(1, denominator), 0, 1);
	const screenRadius = nodePointSize(point.nodeRadius, 0.24) * nodeScreenScale(clampedZoom);
	const apparentSignal = clampNumber((screenRadius - 2.5) / 13, 0, 1);
	const viewportSignal = clampNumber(Math.sqrt(Math.max(1, width * height)) / 1200, 0.55, 1.45);
	const nodeCount = Math.max(1, graph.nodes.length || 1);
	const leading = rank < Math.max(10, Math.min(58, Math.ceil(nodeCount * 0.05)));
	const secondary = rank < Math.max(28, Math.min(170, Math.ceil(nodeCount * 0.18)));
	const tertiary = rank < Math.max(80, Math.min(520, Math.ceil(nodeCount * 0.38)));
	let threshold = 1.04 - apparentSignal * 0.5 - sizeSignal * 0.34 - degreeSignal * 0.2 - salienceSignal * 0.3 - (viewportSignal - 0.55) * 0.08;

	if (leading) threshold -= 0.24;
	else if (secondary) threshold -= 0.17;
	else if (tertiary) threshold -= 0.08;
	if (folder) threshold -= node.representativeFile ? 0.22 : 0.15;
	else if (external) threshold -= 0.06;
	if (unresolved) threshold += 0.18;

	threshold = clampNumber(threshold, 0.08, 1.22);
	const fade = smoothstep(threshold - 0.18, threshold + 0.1, revealZoom);
	const leadingFade = leading
		? smoothstep(0.07, 0.26, revealZoom)
		: secondary
			? smoothstep(0.14, 0.44, revealZoom) * 0.92
			: tertiary
				? smoothstep(0.28, 0.7, revealZoom) * 0.74
				: 0;
	const largeFade =
		point.nodeRadius >= 24
			? smoothstep(0.14, 0.42, revealZoom) * 0.98
			: point.nodeRadius >= 15
				? smoothstep(0.24, 0.64, revealZoom) * 0.82
				: 0;
	const apparentFade = !unresolved ? smoothstep(0.12, 0.82, revealZoom) * apparentSignal * 0.96 : 0;
	const smallFade = !unresolved ? smoothstep(0.48, 0.98, revealZoom) * 0.9 : 0;
	const closeFade = !unresolved ? smoothstep(0.82, 1.18, revealZoom) * 0.98 : 0;
	return clampNumber(Math.max(fade, leadingFade, largeFade, apparentFade, smallFade, closeFade), 0, 1);
}

function labelRevealZoom(zoom: number): number {
	return clampNumber(zoom * LABEL_REVEAL_ACCELERATION, MIN_RADIAL_ZOOM, MAX_RADIAL_ZOOM);
}

function labelScreenScale(zoom: number): number {
	const clampedZoom = clampNumber(zoom, MIN_RADIAL_ZOOM, MAX_RADIAL_ZOOM);
	return 0.62 + smoothstep(0.06, 1.48, clampedZoom) * 0.88;
}

export interface LabelView extends RadialCameraView {
	width: number;
	height: number;
}

export interface PlacedLabel {
	node: WorldNode;
	x: number;
	y: number;
	fontSize: number;
	maxWidth: number;
	opacity: number;
	root: boolean;
	active: boolean;
	strong: boolean;
	dim: boolean;
	direct: boolean;
}

interface Candidate extends PlacedLabel {
	point: RadialPoint;
	score: number;
	rank: number;
	bounds: LabelBounds;
	text?: SpatialBounds;
	highlightText?: SpatialBounds;
	highlightFont?: RadialLabelFont;
}

/** Rank once per scene. Keep the most recent text boxes for both styles so
 * moving in and out of a large branch does not remeasure its names. */
export class RadialLabelPlanner {
	private readonly ranked: Candidate[] = [];
	private readonly direct: Candidate[] = [];
	private readonly automatic: Candidate[] = [];
	private readonly placed: Candidate[] = [];

	constructor(private readonly graph: VisibleWorldGraph, positions: ReadonlyMap<string, RadialPoint>, nodes: WorldNode[]) {
		for (const node of nodes) {
			const point = positions.get(node.id);
			if (!point) continue;
			this.ranked.push({
				node, point, score: labelScore(node, point, graph), root: node.id === graph.rootId || node.id === ROOT_ID,
				x: 0, y: 0, fontSize: 0, maxWidth: 0,
				text: undefined, highlightText: undefined, highlightFont: undefined,
				opacity: 1, active: false, strong: false, dim: false, direct: false, rank: 0,
				bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, highlighted: false, crowded: undefined },
			});
		}
		this.ranked.sort((a, b) => labelPriority(b.node, graph) - labelPriority(a.node, graph) || b.score - a.score);
	}

	/** The result is owned by the planner until the next frame. Highlighted
	 * names take priority over unrelated root, focus and automatic names. */
	plan(view: LabelView, active: RadialActiveState, visibility: LabelVisibility, palette: RadialPalette, depthLimit = Infinity,
		highlightFont?: RadialLabelFont): readonly PlacedLabel[] {
		const { width, height, centerX, centerY, zoom } = view;
		const screen = new RadialTransform(view.rotation, zoom);
		this.placed.length = this.direct.length = this.automatic.length = 0;
		let rank = 0;
		for (const item of this.ranked) {
			if (item.point.depth > depthLimit) continue;
			const dx = item.point.x - centerX, dy = item.point.y - centerY;
			const x = screen.x(dx, dy) + width / 2;
			const y = screen.y(dx, dy) + height / 2;
			if (x < -160 || y < -80 || x > width + 160 || y > height + 120) continue;
			const id = item.node.id;
			item.x = x;
			item.y = y;
			item.rank = rank++;
			item.active = id === active.activeNodeId;
			item.bounds.highlighted = item.active || active.labelNodes.has(id) || active.pinnedNodeIds.has(id);
			item.direct = item.bounds.highlighted || item.root || id === this.graph.focusId;
			if (item.direct) this.direct.push(item);
			else if (visibility === 'auto') this.automatic.push(item);
		}

		const viewportScale = clampNumber(Math.sqrt(Math.max(1, width * height)) / 1050, 0.65, 1.8);
		const reveal = labelRevealZoom(zoom);
		const capacity = 40 + smoothstep(0.035, 0.42, reveal) * 64 + smoothstep(0.36, 1.3, reveal) * 112 + smoothstep(1.1, 6, reveal) * 72;
		const budget = Math.round(Math.min(palette.maxLabels, capacity * viewportScale));
		const occupied = this.direct.length + this.automatic.length > 1 ? new RadialLabelOccupancy() : null;
		const baseScale = labelScreenScale(zoom);
		const notePad = 6 + (1 - smoothstep(0.04, 0.45, reveal)) * 12;
		let autoShown = 0;
		for (const group of [this.direct, this.automatic]) {
			for (const item of group) {
				const { direct, point, node, root } = item;
				if (!direct && autoShown >= budget) break;
				const folder = node.type === 'folder', leading = item.rank < 36;
				const scale = baseScale * (root ? 1.18 : point.nodeRadius >= 24 ? 1.1 : point.nodeRadius >= 15 ? 1.04 : 1);
				const fontSize = Math.max(root ? 14 : 9.5, 12 * scale);
				const maxWidth = Math.round(root ? Math.max(200, 240 * scale) : (folder ? 210 : leading ? 196 : 180) * scale);
				if (fontSize !== item.fontSize || maxWidth !== item.maxWidth) {
					item.text = item.highlightText = undefined;
					item.fontSize = fontSize;
					item.maxWidth = maxWidth;
				}
				if (item.highlightFont !== highlightFont) {
					item.highlightFont = highlightFont;
					item.highlightText = undefined;
				}
				const text = item.bounds.highlighted && highlightFont
					? item.highlightText ??= radialLabelBounds(node.title, 0, 0, fontSize, maxWidth, 0, highlightFont)
					: item.text ??= radialLabelBounds(node.title, 0, 0, fontSize, maxWidth, 0);
				const radius = Math.max(5, nodeVisualPointSize(point.nodeRadius, palette.nodeScale, zoom) * 0.62);
				const offset = Math.max(9, radius + 6 * scale);
				let labelY = item.y + offset;
				// Keep the name of a visible active node inside the map at the edges.
				if (item.active && item.x >= 0 && item.x <= width && item.y >= 0 && item.y <= height) {
					const halfWidth = Math.min(text.maxX, width / 2);
					item.x = clampNumber(item.x, halfWidth, width - halfWidth);
					if (labelY + text.maxY > height) labelY = Math.max(0, item.y - offset - text.maxY);
				}
				item.y = labelY;
				// Highlighted names need only their text box, including the CSS
				// padding. Extra spacing is for lower-priority labels.
				const box = item.bounds;
				const pad = box.highlighted ? 0 : direct || folder ? 4 : notePad;
				box.minX = item.x - (text.maxX + pad);
				box.maxX = item.x + (text.maxX + pad);
				box.minY = item.y - pad;
				box.maxY = item.y + text.maxY + pad;
				if (box.maxX < 0 || box.minX > width || box.maxY < 0 || box.minY > height) continue;
				if (!direct && occupied?.intersects(box)) continue;
				occupied?.add(box);
				item.strong = !root && (box.highlighted || leading || folder);
				item.dim = active.dimOthers && !direct && !active.relatedNodes.has(node.id);
				item.opacity = root || box.highlighted ? 1 : 0.96;
				if (!direct) {
					autoShown++;
					const strength = Math.max(folder ? 0.76 : 0.5, zoomLabelStrength(node, point, zoom, item.rank, Math.max(1, rank - 1), this.graph, width, height));
					item.opacity = Math.min(item.dim ? 0.34 : 0.9, 0.22 + strength * 0.68);
				}
				this.placed.push(item);
			}
			if (group === this.direct && occupied && this.placed.length > 1) {
				// The active name counts toward the group size but always stays visible.
				// Hidden boxes still reserve space against automatic names.
				let kept = 0;
				for (const item of this.placed) {
					if (!item.active && occupied.shouldHideDirect(item.bounds)) continue;
					this.placed[kept++] = item;
				}
				this.placed.length = kept;
			}
		}
		return this.placed;
	}
}
