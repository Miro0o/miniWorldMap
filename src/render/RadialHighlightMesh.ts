import { BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, LineBasicMaterial, Mesh } from 'three';
import type { WorldEdge } from '../world/types';
import { radialEdgeHighlightKind, type RadialEdgeHighlightKind, type RadialPalette } from './radialAppearance';
import { edgeZoomDetail } from './radialScale';

export interface EdgeVisual {
	key: string;
	depth: number;
	edge: WorldEdge;
	points: { x: number; y: number }[];
}

const STRIDE = 18; // Two triangles per line segment, three coordinates per vertex.

/** One mesh per scene. Capacity grows only when a longer path is requested.
 * Changing the zoom updates only positions. Pan is a camera operation. */
export class RadialHighlightMesh extends Mesh<BufferGeometry, LineBasicMaterial> {
	private capacity = 0;
	private paths: EdgeVisual[] = [];
	private readonly colors: Record<RadialEdgeHighlightKind, Color>;

	constructor(palette: RadialPalette) {
		// Mesh still draws triangles for width. Use the edges' vertex-color
		// shader so the first hover can reuse the program from the overview.
		super(new BufferGeometry(), new LineBasicMaterial({
			vertexColors: true, transparent: true, opacity: palette.highlightOpacity, depthWrite: false, depthTest: false,
		}));
		this.colors = {
			hierarchy: new Color(palette.highlightHierarchy),
			'note-link': new Color(palette.highlightNoteLink),
			'outside-link': new Color(palette.highlightOutsideLink),
			'unresolved-link': new Color(palette.highlightUnresolvedLink),
		};
		this.renderOrder = 1;
		this.frustumCulled = false;
		this.visible = false;
	}

	select(ids: ReadonlySet<string>, visuals: ReadonlyMap<string, EdgeVisual>, zoom: number, depthLimit = Infinity): void {
		this.paths.length = 0;
		let segments = 0;
		for (const key of ids) {
			const path = visuals.get(key);
			if (!path || path.depth > depthLimit || path.points.length < 2) continue;
			this.paths.push(path);
			segments += path.points.length - 1;
		}
		if (segments > this.capacity) {
			this.capacity = 2 ** Math.ceil(Math.log2(segments));
			this.geometry.dispose();
			this.geometry = new BufferGeometry();
			for (const name of ['position', 'color']) {
				const attr = new BufferAttribute(new Float32Array(this.capacity * STRIDE), 3);
				this.geometry.setAttribute(name, attr.setUsage(DynamicDrawUsage));
			}
		}
		this.updateWidth(zoom, true);
	}

	updateWidth(zoom: number, recolor = false): void {
		this.visible = this.paths.length > 0;
		if (!this.visible) {
			this.geometry.setDrawRange(0, 0);
			return;
		}
		const positions = this.geometry.getAttribute('position') as BufferAttribute;
		const colors = this.geometry.getAttribute('color') as BufferAttribute;
		const treeWidth = 1.6 + 0.6 * edgeZoomDetail(zoom);
		let offset = 0;
		for (const { edge, points } of this.paths) {
			const kind = radialEdgeHighlightKind(edge);
			const width = kind === 'unresolved-link' ? 1.6
				: edge.type === 'hierarchy' || edge.type === 'external-hierarchy' ? treeWidth : 1.8;
			const half = Math.max(0.1, width / zoom / 2);
			const color = this.colors[kind];
			for (let i = 1; i < points.length; i++) {
				const a = points[i - 1]!, b = points[i]!;
				const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
				if (!Number.isFinite(length) || length <= 0.001) continue;
				const nx = -dy / length * half, ny = dx / length * half;
				positions.setXYZ(offset, a.x + nx, a.y + ny, 2);
				positions.setXYZ(offset + 1, a.x - nx, a.y - ny, 2);
				positions.setXYZ(offset + 2, b.x - nx, b.y - ny, 2);
				positions.setXYZ(offset + 3, a.x + nx, a.y + ny, 2);
				positions.setXYZ(offset + 4, b.x - nx, b.y - ny, 2);
				positions.setXYZ(offset + 5, b.x + nx, b.y + ny, 2);
				if (recolor) for (let j = offset; j < offset + 6; j++) colors.setXYZ(j, color.r, color.g, color.b);
				offset += 6;
			}
		}
		this.geometry.setDrawRange(0, offset);
		if (!offset) {
			this.visible = false;
			return;
		}
		upload(positions, offset);
		if (recolor) upload(colors, offset);
	}
}

function upload(attribute: BufferAttribute, count: number): void {
	attribute.clearUpdateRanges();
	attribute.addUpdateRange(0, count * 3);
	attribute.needsUpdate = true;
}
