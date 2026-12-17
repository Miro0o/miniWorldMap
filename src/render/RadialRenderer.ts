import {
	BufferAttribute,
	LineBasicMaterial,
	LineSegments,
	OrthographicCamera,
	Points,
	Scene,
	ShaderMaterial,
	WebGLRenderer,
} from 'three';
import type { LabelVisibility } from '../settings';
import type { RadialLayout, RadialPoint, RadialRoute } from '../layout/radial/layoutRadial';
import { ROOT_ID, type VisibleWorldGraph, type WorldEdge, type WorldNode } from '../world/types';
import { emptyActiveState, type RadialActiveState } from '../world/radialActiveState';
import { RADIAL_NODE_FRAGMENT_SHADER, RADIAL_NODE_VERTEX_SHADER } from './shaders';
import { SpatialIndex, type SpatialBounds } from './SpatialIndex';
import { normalizeRotation, RadialTransform, type RadialCameraView } from './radialCamera';
import { RadialLabelPlanner, type RadialLabelFont } from './radialLabelPlacement';
import { RadialGeometry } from './RadialGeometry';
import { RadialRingGuides } from './RadialRingGuides';
import { RadialLabelLayer } from './RadialLabelLayer';
import { RadialHighlightMesh, type EdgeVisual } from './RadialHighlightMesh';
import { PALETTES, edgeColor, nodeColors, nodeShapeCode, nodeShapeKind, nodeShapeScale,
	radialNodeColorKind, radialFallbackBackground, type RadialPalette, type RadialResolvedScheme } from './radialAppearance';
import { MIN_RADIAL_ZOOM, MAX_RADIAL_ZOOM, NODE_BASE_POINT, nodePointSize, nodeScreenScale, nodeSizeContrast,
	nodeVisualPointSize, nodeMinPoint, nodeMaxPoint, clampNumber, edgeZoomDetail } from './radialScale';

export { MIN_RADIAL_ZOOM, MAX_RADIAL_ZOOM } from './radialScale';
export { radialEdgeHighlightKind, radialNodeColorKind, radialNodeShapeKind, radialFallbackBackground,
	type RadialNodeColorKind, type RadialNodeShapeKind, type RadialResolvedScheme, type RadialEdgeHighlightKind } from './radialAppearance';
export { emptyActiveState, type RadialActiveState } from '../world/radialActiveState';

enum Change {
	Draw = 1,
	Labels = 2,
	Selection = 4,
	Zoom = 8,
	Camera = 16,
	Reveal = 32,
}

export class RadialRenderer {
	private renderer: WebGLRenderer | null = null;
	readonly camera: OrthographicCamera;
	readonly domElement: HTMLCanvasElement;

	private scene = new Scene();
	private labelRoot: HTMLElement;
	private ringSegments: RadialRingGuides | null = null;
	private hierarchySegments: LineSegments<RadialGeometry, LineBasicMaterial> | null = null;
	private linkSegments: LineSegments<RadialGeometry, LineBasicMaterial> | null = null;
	private linkBaseOpacity = PALETTES.night.linkOpacity;
	private highlightSegments: RadialHighlightMesh | null = null;
	private nodePoints: Points | null = null;
	private nodeGeometry: RadialGeometry | null = null;
	private nodeMaterial: ShaderMaterial | null = null;
	private nodeIds: string[] = [];
	private labelPlanner: RadialLabelPlanner | null = null;
	private labelLayer: RadialLabelLayer | null = null;
	private highlightFont?: RadialLabelFont;
	private labelElements = new Map<string, HTMLElement>();
	private allEdgeVisuals = new Map<string, EdgeVisual>();
	private nodeHitIndex: SpatialIndex<WorldNode> | null = null;
	private edgeHitIndex: SpatialIndex<EdgeVisual> | null = null;
	private linkPickingEnabled = false;
	private maxHitNodeRadius = 0;
	private graph: VisibleWorldGraph | null = null;
	private layout: RadialLayout | null = null;
	private active: RadialActiveState = emptyActiveState();
	private width = 1;
	private height = 1;
	private centerX = 0;
	private centerY = 0;
	private zoom = 1;
	private scheme: RadialResolvedScheme = 'night';
	private background = PALETTES.night.bg;
	private revealFrame = 0;
	private fadeTimer = 0;
	private contextOverlay: HTMLElement | null = null;
	private revealOverlay: HTMLElement | null = null;
	private renderBatchDepth = 0;
	private pendingChanges = 0;
	private showRingGuides = false;
	private revealDepthLimit = Number.POSITIVE_INFINITY;
	private currentLabelVisibility: LabelVisibility = 'auto';
	private sceneAppearance: { scheme: RadialResolvedScheme; showRingGuides: boolean; pixelRatio: number } | null = null;

	constructor(private container: HTMLElement, private contextMessage: () => string) {
		this.container.addClass('is-radial-preparing');
		this.domElement = container.createEl('canvas', { cls: 'mwm-radial-canvas' });
		this.domElement.tabIndex = 0;
		this.labelRoot = container.createDiv({ cls: 'mwm-radial-labels' });
		this.camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 5000);
		this.camera.position.set(0, 0, 1000);
		this.camera.lookAt(0, 0, 0);
	}

	/** Create the context after the loading UI has painted. Size it once at
	 * the pane's actual resolution, before the first scene arrives. */
	prepare(): void {
		if (this.renderer) return;
		this.renderer = new WebGLRenderer({ canvas: this.domElement, antialias: true, alpha: false });
		this.renderer.setDrawingBufferSize(this.width, this.height, Math.min(window.devicePixelRatio || 1, 2));
		this.renderer.setClearColor(this.background, 1);
		this.domElement.addEventListener('webglcontextlost', this.onContextLost);
		this.domElement.addEventListener('webglcontextrestored', this.onContextRestored);
		this.labelLayer ??= new RadialLabelLayer(this.labelRoot, this.labelElements);
		this.highlightFont = this.labelLayer.measureHighlightFont();
	}

	private readonly onContextLost = (event: Event) => {
		event.preventDefault();
		this.contextOverlay ??= this.container.createDiv({ cls: 'mwm-radial-loading', text: this.contextMessage() });
	};

	// Three restores its resources first. Render a frame even when the pointer stays still.
	private readonly onContextRestored = () => {
		this.contextOverlay?.remove();
		this.contextOverlay = null;
		this.render();
	};

	setTheme(scheme: RadialResolvedScheme, background = radialFallbackBackground(scheme)): boolean {
		const schemeChanged = this.scheme !== scheme;
		const backgroundChanged = this.background !== background;
		if (!schemeChanged && !backgroundChanged) return false;
		this.scheme = scheme;
		this.background = background;
		if (schemeChanged) this.highlightFont = undefined;
		this.renderer?.setClearColor(this.background, 1);
		if (schemeChanged && this.nodeMaterial) {
			const pixelScale = this.nodeMaterial.uniforms['uPixelScale'];
			if (pixelScale) pixelScale.value = 1000 * Math.min(window.devicePixelRatio || 1, 2);
			this.updateNodeScale();
		}
		this.render();
		return schemeChanged;
	}

	setData(graph: VisibleWorldGraph, layout: RadialLayout, labelVisibility: LabelVisibility, showRingGuides = false): void {
		this.prepare();
		const geometryChanged = this.graph !== graph || this.layout !== layout;
		this.graph = graph;
		this.layout = layout;
		this.showRingGuides = showRingGuides;
		if (geometryChanged) this.rebuildHitIndexes(graph, layout);
		const appearance = this.sceneAppearance;
		if (geometryChanged || !appearance || appearance.scheme !== this.scheme
			|| appearance.showRingGuides !== showRingGuides
			|| appearance.pixelRatio !== Math.min(window.devicePixelRatio || 1, 2)) {
			this.rebuildSceneObjects(labelVisibility);
		} else {
			// Unchanged metadata must not dispose and upload the same buffers again.
			this.setActive(this.active, labelVisibility);
		}
	}

	private rebuildHitIndexes(graph: VisibleWorldGraph, layout: RadialLayout): void {
		this.maxHitNodeRadius = 0;
		const nodes = graph.nodes.filter((node) => layout.positions.has(node.id));
		this.nodeHitIndex = new SpatialIndex(nodes, (node) => {
			const point = layout.positions.get(node.id)!;
			this.maxHitNodeRadius = Math.max(this.maxHitNodeRadius, point.nodeRadius);
			return { minX: point.x, minY: point.y, maxX: point.x, maxY: point.y };
		});
		this.allEdgeVisuals.clear();
		for (const edges of new Set([graph.hierarchyEdges, graph.linkEdges, graph.hoverLinkEdges])) {
			for (const edge of edges) {
				if (this.allEdgeVisuals.has(edge.id)) continue;
				const visual = this.edgeVisual(edge, layout);
				if (visual) this.allEdgeVisuals.set(edge.id, visual);
			}
		}
		this.edgeHitIndex = null;
		if (this.linkPickingEnabled) this.ensureEdgeHitIndex();
	}

	setLinkPickingEnabled(enabled: boolean): void {
		this.linkPickingEnabled = enabled;
		if (enabled && this.graph) this.ensureEdgeHitIndex();
	}

	private ensureEdgeHitIndex(): SpatialIndex<EdgeVisual> {
		if (this.edgeHitIndex) return this.edgeHitIndex;
		const links = [...this.allEdgeVisuals.values()].filter(({ edge }) => edge.type !== 'hierarchy' && edge.type !== 'external-hierarchy');
		this.edgeHitIndex = new SpatialIndex(links, (visual) => {
			const bounds: SpatialBounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
			for (const point of visual.points) {
				bounds.minX = Math.min(bounds.minX, point.x);
				bounds.minY = Math.min(bounds.minY, point.y);
				bounds.maxX = Math.max(bounds.maxX, point.x);
				bounds.maxY = Math.max(bounds.maxY, point.y);
			}
			return bounds;
		});
		return this.edgeHitIndex;
	}

	private rebuildSceneObjects(labelVisibility = this.currentLabelVisibility): void {
		if (!this.graph || !this.layout) return;
		this.disposeObjects();
		this.buildRings();
		this.buildEdges(this.graph.hierarchyEdges, 'hierarchy');
		this.buildEdges(this.graph.linkEdges, 'links');
		this.buildNodes(this.graph, this.layout);
		this.currentLabelVisibility = labelVisibility;
		this.invalidate(Change.Selection | Change.Labels | Change.Reveal);
		this.sceneAppearance = { scheme: this.scheme, showRingGuides: this.showRingGuides,
			pixelRatio: Math.min(window.devicePixelRatio || 1, 2) };
	}

	resize(width: number, height: number): void {
		const w = Math.max(1, Math.floor(width)), h = Math.max(1, Math.floor(height));
		if (w === this.width && h === this.height) return;
		this.width = w;
		this.height = h;
		this.renderer?.setSize(this.width, this.height, false);
		this.camera.left = -this.width / 2;
		this.camera.right = this.width / 2;
		this.camera.top = this.height / 2;
		this.camera.bottom = -this.height / 2;
		this.invalidate(Change.Camera | Change.Labels);
	}

	setView(centerX: number, centerY: number, zoom: number, rotation = this.camera.rotation.z): void {
		const nextZoom = this.clampZoom(zoom);
		const nextRotation = normalizeRotation(rotation);
		const zoomChanged = this.zoom !== nextZoom;
		const reframe = zoomChanged || this.centerX !== centerX || this.centerY !== centerY;
		if (!reframe && this.camera.rotation.z === nextRotation) return;
		this.centerX = Number.isFinite(centerX) ? centerX : 0;
		this.centerY = Number.isFinite(centerY) ? centerY : 0;
		this.zoom = nextZoom;
		// A roll leaves the projection and the ring guides' enclosing disc unchanged.
		if (this.camera.rotation.z !== nextRotation) this.camera.rotation.z = nextRotation;
		this.invalidate(Change.Labels | (reframe ? Change.Camera : 0) | (zoomChanged ? Change.Zoom : 0));
	}

	getView(): RadialCameraView {
		return { centerX: this.centerX, centerY: this.centerY, zoom: this.zoom, rotation: this.camera.rotation.z };
	}

	clampZoom(zoom: number): number {
		const overview = this.layout ? Math.min(Math.max(1, this.width - 42) / Math.max(1, this.layout.width),
			Math.max(1, this.height - 42) / Math.max(1, this.layout.height)) : 1;
		const minimum = Math.min(MIN_RADIAL_ZOOM, overview * 0.05);
		return Math.min(Math.max(Number.isFinite(zoom) ? zoom : 1, minimum), MAX_RADIAL_ZOOM);
	}

	showLoadingMask(text: string): void {
		cancelAnimationFrame(this.revealFrame);
		this.setRevealDepthLimit(Infinity);
		this.container.removeClass('is-radial-revealing');
		this.container.removeClass('is-radial-depth-revealing');
		// Keep the committed scene visible and interactive while the next
		// layout is computing. Only initial startup needs an opaque mask.
		if (this.graph) this.container.removeClass('is-radial-preparing');
		else this.container.addClass('is-radial-preparing');
		this.ensureRevealOverlay(text);
	}

	clearLoadingMask(fade = false): void {
		cancelAnimationFrame(this.revealFrame);
		this.setRevealDepthLimit(Number.POSITIVE_INFINITY);
		this.clearRevealMask(fade);
	}

	beginRenderBatch(): void {
		this.renderBatchDepth++;
	}

	endRenderBatch(): void {
		if (this.renderBatchDepth <= 0) return;
		this.renderBatchDepth--;
		if (this.renderBatchDepth !== 0) return;
		if (this.pendingChanges) this.flush();
	}

	fitToLayout(rootId: string | null = null): boolean {
		if (!this.layout || this.width < 8 || this.height < 8) return false;
		const inset = 42;
		const availableWidth = Math.max(1, this.width - inset);
		const availableHeight = Math.max(1, this.height - inset);
		const rootPoint = rootId !== null ? (this.layout.positions.get(rootId) ?? this.layout.positions.get(ROOT_ID)) : null;
		const centerX = rootPoint?.x ?? this.layout.width / 2, centerY = rootPoint?.y ?? this.layout.height / 2;
		// Fit the whole map around the chosen root. A dense pair's readable
		// zoom is a detail view, not a lower bound on overview framing.
		const width = 2 * Math.max(centerX, this.layout.width - centerX);
		const height = 2 * Math.max(centerY, this.layout.height - centerY);
		const cos = Math.abs(Math.cos(this.camera.rotation.z)), sin = Math.abs(Math.sin(this.camera.rotation.z));
		const zoom = Math.min(availableWidth / Math.max(1, cos * width + sin * height),
			availableHeight / Math.max(1, sin * width + cos * height));
		this.setView(centerX, centerY, zoom);
		return true;
	}

	playRevealFromRoot(rootId: string, text: string, durMs = 0): void {
		cancelAnimationFrame(this.revealFrame);
		if (!this.graph || !this.layout || this.width < 2 || this.height < 2) {
			this.clearRevealMask(false);
			return;
		}
		const depths = revealDepths(this.graph, this.layout, rootId);
		if (depths.length === 0) {
			this.clearRevealMask(false);
			return;
		}
		const duration = durMs > 0 ? durMs : clampNumber(680 + depths.length * 165, 1150, 3600);
		let lastIndex = 0;
		this.setRevealDepthLimit(depths[0] ?? 0);
		this.ensureRevealOverlay(text);
		this.container.removeClass('is-radial-preparing');
		this.container.addClass('is-radial-depth-revealing');
		this.fadeRevealOverlay();
		const start = performance.now();
		const step = (now: number) => {
			const p = Math.min(Math.max((now - start) / duration, 0), 1);
			const index = Math.min(depths.length - 1, Math.floor(p * depths.length));
			if (index !== lastIndex) {
				lastIndex = index;
				this.setRevealDepthLimit(depths[index] ?? 0);
			}
			if (p < 1) {
				this.revealFrame = window.requestAnimationFrame(step);
				return;
			}
			this.setRevealDepthLimit(Number.POSITIVE_INFINITY);
			this.clearRevealMask(true);
		};
		this.revealFrame = window.requestAnimationFrame(step);
	}

	setActive(active: RadialActiveState, labelVisibility: LabelVisibility): void {
		const changed = this.active !== active;
		if (!changed && labelVisibility === this.currentLabelVisibility) return;
		this.active = active;
		this.currentLabelVisibility = labelVisibility;
		this.invalidate(Change.Labels | (changed ? Change.Selection : 0));
	}

	refreshLabelStyle(): void {
		this.highlightFont = undefined;
		if (this.labelLayer?.releaseCanvas() || this.active.hasActive) this.invalidate(Change.Labels);
	}

	render(): void {
		this.invalidate(Change.Draw);
	}

	private invalidate(changes: number): void {
		this.pendingChanges |= changes;
		if (!(this.renderBatchDepth > 0)) this.flush();
	}

	/** Commit only the resources affected by this batch, against its final
	 * camera and selection. A drag never touches the highlight buffers. */
	private flush(): void {
		const changes = this.pendingChanges;
		this.pendingChanges = 0;
		if (changes & Change.Reveal) {
			const limit = this.revealDepthLimit + 0.001;
			this.nodeGeometry?.reveal(limit);
			this.hierarchySegments?.geometry.reveal(limit);
			this.linkSegments?.geometry.reveal(limit);
		}
		if (changes & Change.Camera) this.applyCamera();
		if (changes & (Change.Camera | Change.Reveal)) {
			if (this.layout) this.ringSegments?.update(this.layout, { ...this.getView(), width: this.width, height: this.height }, this.revealDepthLimit);
		}
		if (changes & Change.Zoom) this.updateNodeScale();
		if (changes & (Change.Selection | Change.Zoom)) this.updateEdgeDim();
		if (changes & Change.Selection) this.updateNodeDim();
		if (changes & (Change.Selection | Change.Reveal)) {
			if (!this.highlightSegments && this.active.highlightedEdges.size) {
				this.highlightSegments = new RadialHighlightMesh(this.palette());
				this.scene.add(this.highlightSegments);
			}
			this.highlightSegments?.select(this.active.highlightedEdges, this.allEdgeVisuals, this.zoom, this.revealDepthLimit + 0.001);
		} else if (changes & Change.Zoom) {
			this.highlightSegments?.updateWidth(this.zoom);
		}
		if (changes & Change.Labels) this.updateLabels();
		if (this.graph) this.renderer?.render(this.scene, this.camera);
	}

	worldToScreen(x: number, y: number): { x: number; y: number } {
		const screen = new RadialTransform(this.camera.rotation.z, this.zoom);
		const dx = x - this.centerX, dy = y - this.centerY;
		return {
			x: screen.x(dx, dy) + this.width / 2,
			y: screen.y(dx, dy) + this.height / 2,
		};
	}

	screenToWorld(x: number, y: number): { x: number; y: number } {
		const world = new RadialTransform(this.camera.rotation.z, 1 / this.zoom);
		const dx = x - this.width / 2, dy = y - this.height / 2;
		return {
			x: this.centerX + world.x(dx, dy),
			y: this.centerY + world.y(dx, dy),
		};
	}

	hitTest(
		screenX: number,
		screenY: number,
		includeLinks: boolean,
		includeNodes = true,
	): { nodeId: string | null; edge: WorldEdge | null } {
		if (!this.graph || !this.layout) return { nodeId: null, edge: null };
		const world = this.screenToWorld(screenX, screenY);
		let bestNode: { id: string; distance: number } | null = null;
		if (includeNodes) {
			const maxRadius = Math.max(this.maxHitNodeRadius * 0.36, Math.max(4, nodeMaxPoint(this.zoom) * 0.55) / this.zoom) + Math.max(5, 6 / this.zoom);
			for (const node of this.nodeHitIndex?.query(world.x, world.y, maxRadius) ?? []) {
				const point = this.layout.positions.get(node.id);
				if (!this.pointRevealVisible(point)) continue;
				const distance = Math.hypot(world.x - point.x, world.y - point.y);
				const visualRadius = Math.max(4, nodeVisualPointSize(point.nodeRadius, this.palette().nodeScale, this.zoom) * 0.55);
				const radius = Math.max(point.nodeRadius * 0.36, visualRadius / this.zoom) + Math.max(5, 6 / this.zoom);
				if (distance <= radius && (!bestNode || distance < bestNode.distance)) bestNode = { id: node.id, distance };
			}
		}
		if (bestNode) return { nodeId: bestNode.id, edge: null };
		if (!includeLinks) return { nodeId: null, edge: null };
		let bestEdge: { edge: WorldEdge; distance: number } | null = null;
		for (const visual of this.ensureEdgeHitIndex().query(world.x, world.y, Math.max(10, 8 / this.zoom))) {
			if (visual.depth > this.revealDepthLimit + 0.001) continue;
			const distance = distanceToPolyline(world, visual.points);
			if (distance <= Math.max(10, 8 / this.zoom) && (!bestEdge || distance < bestEdge.distance)) {
				bestEdge = { edge: visual.edge, distance };
			}
		}
		return { nodeId: null, edge: bestEdge?.edge ?? null };
	}

	nodePoint(nodeId: string): RadialPoint | null {
		return this.layout?.positions.get(nodeId) ?? null;
	}

	dispose(): void {
		cancelAnimationFrame(this.revealFrame);
		this.domElement.removeEventListener('webglcontextlost', this.onContextLost);
		this.domElement.removeEventListener('webglcontextrestored', this.onContextRestored);
		this.disposeObjects();
		this.renderer?.dispose();
		this.renderer = null;
		window.clearTimeout(this.fadeTimer);
		this.contextOverlay?.remove();
		this.revealOverlay?.remove();
		this.domElement.remove();
		this.labelRoot.remove();
		this.allEdgeVisuals.clear();
		this.nodeHitIndex = null;
		this.edgeHitIndex = null;
		this.graph = null;
		this.layout = null;
	}

	private palette(): RadialPalette {
		return PALETTES[this.scheme];
	}

	private ensureRevealOverlay(text: string): void {
		window.clearTimeout(this.fadeTimer);
		if (!this.revealOverlay) {
			this.revealOverlay = this.container.createDiv({ cls: 'mwm-radial-loading', text });
			if (!this.graph) this.revealOverlay.addClass('is-initial');
		} else {
			if (this.graph) this.revealOverlay.removeClass('is-initial');
			this.revealOverlay.removeClass('is-fading');
			this.revealOverlay.setText(text);
		}
	}

	private clearRevealMask(fade: boolean): void {
		this.container.removeClass('is-radial-revealing');
		this.container.removeClass('is-radial-depth-revealing');
		this.container.removeClass('is-radial-preparing');
		if (!this.revealOverlay) return;
		if (!fade) {
			this.revealOverlay.remove();
			this.revealOverlay = null;
			return;
		}
		this.fadeRevealOverlay();
	}

	private fadeRevealOverlay(): void {
		if (!this.revealOverlay) return;
		const overlay = this.revealOverlay;
		overlay.addClass('is-fading');
		window.clearTimeout(this.fadeTimer);
		this.fadeTimer = window.setTimeout(() => {
			if (this.revealOverlay !== overlay) return;
			overlay.remove();
			this.revealOverlay = null;
		}, 220);
	}

	private setRevealDepthLimit(limit: number): void {
		const next = Number.isFinite(limit) ? limit : Number.POSITIVE_INFINITY;
		if (this.revealDepthLimit === next) return;
		this.revealDepthLimit = next;
		this.invalidate(Change.Reveal | Change.Labels);
	}

	private applyCamera(): void {
		this.camera.position.set(this.centerX, this.centerY, 1000);
		this.camera.zoom = this.zoom;
		this.camera.updateProjectionMatrix();
	}

	private buildRings(): void {
		if (!this.showRingGuides || !this.layout?.rings.length) return;
		this.ringSegments = new RadialRingGuides(this.palette());
		this.scene.add(this.ringSegments);
		this.pendingChanges |= Change.Camera;
	}

	private buildEdges(edges: WorldEdge[], kind: 'hierarchy' | 'links'): void {
		const visuals: EdgeVisual[] = [];
		let componentCount = 0;
		const palette = this.palette();
		for (const edge of edges) {
			const visual = this.allEdgeVisuals.get(edge.id);
			if (!visual) continue;
			visuals.push(visual);
			componentCount += Math.max(0, visual.points.length - 1) * 6;
		}
		// Write the final GPU arrays directly instead of growing JS arrays and
		// copying them. Vertex order, coordinates and colors are unchanged.
		const geometry = new RadialGeometry(componentCount / 3);
		const positions = new Float32Array(componentCount);
		const colors = new Float32Array(componentCount);
		let offset = 0;
		const z = kind === 'hierarchy' ? -1 : -2;
		for (const visual of visuals) {
			const color = edgeColor(visual.edge, kind, palette);
			geometry.depths.fill(visual.depth, offset / 3, offset / 3 + (visual.points.length - 1) * 2);
			for (let i = 0; i < visual.points.length - 1; i++) {
				const a = visual.points[i]!;
				const b = visual.points[i + 1]!;
				positions[offset] = a.x;
				positions[offset + 1] = a.y;
				positions[offset + 2] = z;
				positions[offset + 3] = b.x;
				positions[offset + 4] = b.y;
				positions[offset + 5] = z;
				colors[offset] = colors[offset + 3] = color.r;
				colors[offset + 1] = colors[offset + 4] = color.g;
				colors[offset + 2] = colors[offset + 5] = color.b;
				offset += 6;
			}
		}
		geometry.setAttribute('position', new BufferAttribute(positions, 3));
		geometry.setAttribute('color', new BufferAttribute(colors, 3));
		const line = new LineSegments(
			geometry,
			new LineBasicMaterial({
				vertexColors: true,
				transparent: true,
				opacity: kind === 'hierarchy' ? palette.treeOpacity : edges.some((edge) => edge.externalCount) ? palette.externalLinkOpacity : palette.linkOpacity,
				depthWrite: false,
			}),
		);
		if (kind === 'hierarchy') this.hierarchySegments = line;
		else {
			this.linkSegments = line;
			// Cache the theme's base value so wheel events do not scan every link.
			this.linkBaseOpacity = line.material.opacity;
		}
		this.scene.add(line);
	}

	private buildNodes(graph: VisibleWorldGraph, layout: RadialLayout): void {
		const palette = this.palette();
		const colorsByKind = nodeColors(palette);
		const visibleNodes = graph.nodes.filter((node) => layout.positions.has(node.id));
		this.labelPlanner = new RadialLabelPlanner(graph, layout.positions, visibleNodes);
		const positions = new Float32Array(visibleNodes.length * 3);
		const colors = new Float32Array(visibleNodes.length * 3);
		const sizes = new Float32Array(visibleNodes.length);
		const ghost = new Float32Array(visibleNodes.length);
		const shapes = new Float32Array(visibleNodes.length);
		const dim = new Float32Array(visibleNodes.length).fill(1);
		this.nodeIds = visibleNodes.map((node) => node.id);
		const geometry = new RadialGeometry(visibleNodes.length);
		visibleNodes.forEach((node, index) => {
			const point = layout.positions.get(node.id);
			geometry.depths[index] = point!.depth;
			const kind = radialNodeColorKind(node, graph.rootId);
			const color = colorsByKind[kind];
			positions[index * 3] = point?.x ?? 0;
			positions[index * 3 + 1] = point?.y ?? 0;
			positions[index * 3 + 2] = 1;
			colors[index * 3] = color.r;
			colors[index * 3 + 1] = color.g;
			colors[index * 3 + 2] = color.b;
			sizes[index] = nodePointSize(point?.nodeRadius ?? 8, palette.nodeScale) * nodeShapeScale(kind);
			ghost[index] = kind === 'outside-note' || kind === 'outside-group' || kind === 'unresolved' ? 1 : 0;
			shapes[index] = nodeShapeCode(nodeShapeKind(kind));
		});
		this.nodeGeometry = geometry;
		this.nodeGeometry.setAttribute('position', new BufferAttribute(positions, 3));
		this.nodeGeometry.setAttribute('color', new BufferAttribute(colors, 3));
		this.nodeGeometry.setAttribute('aSize', new BufferAttribute(sizes, 1));
		this.nodeGeometry.setAttribute('aGhost', new BufferAttribute(ghost, 1));
		this.nodeGeometry.setAttribute('aShape', new BufferAttribute(shapes, 1));
		this.nodeGeometry.setAttribute('aDim', new BufferAttribute(dim, 1));
		this.nodeMaterial = new ShaderMaterial({
			vertexShader: RADIAL_NODE_VERTEX_SHADER,
			fragmentShader: RADIAL_NODE_FRAGMENT_SHADER,
			vertexColors: true,
			transparent: true,
			depthWrite: false,
			uniforms: {
				uPixelScale: { value: 1000 * Math.min(window.devicePixelRatio || 1, 2) },
				uSizeMul: { value: nodeScreenScale(this.zoom) },
				uSizeContrast: { value: nodeSizeContrast(this.zoom) },
				uBasePoint: { value: NODE_BASE_POINT },
				uMinPoint: { value: nodeMinPoint(this.zoom) * Math.min(window.devicePixelRatio || 1, 2) },
				uMaxPoint: { value: nodeMaxPoint(this.zoom) * Math.min(window.devicePixelRatio || 1, 2) },
			},
		});
		this.nodePoints = new Points(this.nodeGeometry, this.nodeMaterial);
		// Transparent highlights must not paint over the small node glyphs.
		this.nodePoints.renderOrder = 2;
		this.nodePoints.frustumCulled = false;
		this.scene.add(this.nodePoints);
	}

	private updateNodeDim(): void {
		if (!this.nodeGeometry) return;
		const attr = this.nodeGeometry.getAttribute('aDim') as BufferAttribute;
		const dim = attr.array as Float32Array;
		const idleOpacity = this.scheme === 'night' ? 0.94 : 0.82;
		for (let i = 0; i < this.nodeIds.length; i++) {
			const id = this.nodeIds[i] ?? '';
			const focused =
				id === this.active.activeNodeId || this.active.pinnedNodeIds.has(id) || id === this.graph?.focusId;
			const related = this.active.relatedNodes.has(id);
			dim[i] = this.active.dimOthers && !focused && !related ? 0.23 : focused ? 1.12 : related ? 0.95 : idleOpacity;
		}
		attr.needsUpdate = true;
	}

	private updateEdgeDim(): void {
		const palette = this.palette();
		const dimmed = this.active.dimOthers;
		// Wheel zoom is multiplicative: interpolate in log space for an even fade.
		// Keep a faint overview floor and restore the full palette in close views.
		const detail = edgeZoomDetail(this.zoom);
		const hierarchyFade = 0.18 + 0.82 * detail;
		const linkFade = 0.05 + 0.95 * detail * detail;
		if (this.hierarchySegments) {
			this.hierarchySegments.material.opacity = palette.treeOpacity * hierarchyFade * (dimmed ? 0.16 : 1);
		}
		if (this.linkSegments) {
			this.linkSegments.material.opacity = this.linkBaseOpacity * linkFade * (dimmed ? 0.14 : 1);
		}
	}

	private updateNodeScale(): void {
		if (!this.nodeMaterial) return;
		const sizeMul = this.nodeMaterial.uniforms['uSizeMul'];
		const sizeContrast = this.nodeMaterial.uniforms['uSizeContrast'];
		const minPoint = this.nodeMaterial.uniforms['uMinPoint'];
		const maxPoint = this.nodeMaterial.uniforms['uMaxPoint'];
		const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
		if (sizeMul) sizeMul.value = nodeScreenScale(this.zoom);
		if (sizeContrast) sizeContrast.value = nodeSizeContrast(this.zoom);
		if (minPoint) minPoint.value = nodeMinPoint(this.zoom) * pixelRatio;
		if (maxPoint) maxPoint.value = nodeMaxPoint(this.zoom) * pixelRatio;
	}

	private edgeVisual(edge: WorldEdge, layout: RadialLayout): EdgeVisual | null {
		const source = layout.positions.get(edge.source);
		const target = layout.positions.get(edge.target);
		if (!source || !target) return null;
		const route = layout.routes.get(edge.id);
		return {
			key: edge.id,
			depth: Math.max(source.depth, target.depth),
			edge,
			points: routePoints(source, target, route),
		};
	}

	private pointRevealVisible(point: RadialPoint | null | undefined): point is RadialPoint {
		return Boolean(point && point.depth <= this.revealDepthLimit + 0.001);
	}

	private updateLabels(labelVisibility: LabelVisibility = this.currentLabelVisibility): void {
		this.currentLabelVisibility = labelVisibility;
		if (!this.graph || !this.layout || !this.labelPlanner) return;
		this.labelLayer ??= new RadialLabelLayer(this.labelRoot, this.labelElements);
		if (this.active.hasActive) this.highlightFont ??= this.labelLayer.measureHighlightFont();
		const view = { ...this.getView(), width: this.width, height: this.height };
		const labels = this.labelPlanner.plan(view, this.active, labelVisibility, this.palette(), this.revealDepthLimit + 0.001, this.highlightFont);
		this.labelLayer.draw(labels, view, this.active.labelNodes);
	}

	private disposeObjects(): void {
		for (const obj of [this.ringSegments, this.hierarchySegments, this.linkSegments, this.highlightSegments, this.nodePoints]) {
			if (!obj) continue;
			this.scene.remove(obj);
			if ('geometry' in obj) obj.geometry.dispose();
			const material = Array.isArray(obj.material) ? obj.material : [obj.material];
			for (const item of material) item.dispose();
		}
		this.ringSegments = null;
		this.hierarchySegments = null;
		this.linkSegments = null;
		this.highlightSegments = null;
		this.nodePoints = null;
		this.nodeGeometry = null;
		this.nodeMaterial = null;
		this.nodeIds = [];
		this.labelPlanner = null;
		this.labelLayer?.reset();
	}
}

function revealDepths(graph: VisibleWorldGraph, layout: RadialLayout, rootId: string): number[] {
	const depths = new Set<number>();
	const rootDepth = layout.positions.get(rootId)?.depth ?? 0;
	depths.add(rootDepth);
	for (const node of graph.nodes) {
		const point = layout.positions.get(node.id);
		if (!point || !Number.isFinite(point.depth)) continue;
		depths.add(Math.max(rootDepth, Math.round(point.depth)));
	}
	return [...depths].sort((a, b) => a - b);
}

function routePoints(source: RadialPoint, target: RadialPoint, route: RadialRoute | undefined): { x: number; y: number }[] {
	if (!route) return [source, target];
	if (route.kind === 'outer') {
		const points: { x: number; y: number }[] = [source];
		const start = route.sourceAngle;
		let end = route.endAngle ?? route.targetAngle;
		let delta = end - start;
		if (Math.abs(delta) > Math.PI) delta += delta > 0 ? -Math.PI * 2 : Math.PI * 2;
		end = start + delta;
		const steps = Math.max(8, Math.ceil(Math.abs(delta) / 0.18));
		for (let i = 0; i <= steps; i++) {
			const angle = start + (delta * i) / steps;
			points.push({
				x: route.centerX + Math.cos(angle) * route.radius,
				y: route.centerY + Math.sin(angle) * route.radius,
			});
		}
		points.push(target);
		return points;
	}
	const midX = (source.x + target.x) / 2;
	const midY = (source.y + target.y) / 2;
	const pull = route.curveStrength ?? 0.16;
	const centerX = Number.isFinite(route.centerX) ? route.centerX : Number.isFinite(source.centerX) ? source.centerX : midX;
	const centerY = Number.isFinite(route.centerY) ? route.centerY : Number.isFinite(source.centerY) ? source.centerY : midY;
	const ctrl = { x: midX + (centerX - midX) * pull, y: midY + (centerY - midY) * pull };
	const points: { x: number; y: number }[] = [];
	for (let i = 0; i <= 12; i++) {
		const t = i / 12;
		const a = (1 - t) * (1 - t);
		const b = 2 * (1 - t) * t;
		const c = t * t;
		points.push({ x: a * source.x + b * ctrl.x + c * target.x, y: a * source.y + b * ctrl.y + c * target.y });
	}
	return points;
}

function distanceToPolyline(point: { x: number; y: number }, points: { x: number; y: number }[]): number {
	let best = Infinity;
	for (let i = 0; i < points.length - 1; i++) {
		const a = points[i];
		const b = points[i + 1];
		if (!a || !b) continue;
		best = Math.min(best, distanceToSegment(point, a, b));
	}
	return best;
}

function distanceToSegment(point: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const len = dx * dx + dy * dy;
	if (len <= 1e-6) return Math.hypot(point.x - a.x, point.y - a.y);
	const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / len));
	return Math.hypot(point.x - (a.x + dx * t), point.y - (a.y + dy * t));
}
