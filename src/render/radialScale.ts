export const MIN_RADIAL_ZOOM = 0.00001;
export const MAX_RADIAL_ZOOM = 6;
export const NODE_BASE_POINT = 4.8;
export function edgeZoomDetail(zoom: number): number {
	return smoothstep(Math.log2(0.005), Math.log2(0.5), Math.log2(zoom));
}

export function nodePointSize(nodeRadius: number, paletteScale: number): number {
	const radius = Math.max(0, Number.isFinite(nodeRadius) ? nodeRadius : 8);
	const gentleBase = 3.9 + radius * paletteScale * 0.86 + Math.sqrt(radius) * 0.48;
	const hubLift = smoothstep(14, 64, radius) * radius * paletteScale * 0.42;
	return clampNumber(gentleBase + hubLift, NODE_BASE_POINT, 42);
}

export function nodeVisualPointSize(nodeRadius: number, paletteScale: number, zoom: number): number {
	const base = nodePointSize(nodeRadius, paletteScale);
	const contrasted = NODE_BASE_POINT + Math.max(0, base - NODE_BASE_POINT) * nodeSizeContrast(zoom);
	return clampNumber(contrasted * nodeScreenScale(zoom), nodeMinPoint(zoom), nodeMaxPoint(zoom));
}

export function nodeScreenScale(zoom: number): number {
	const clampedZoom = clampNumber(zoom, MIN_RADIAL_ZOOM, MAX_RADIAL_ZOOM);
	return (
		0.86 +
		smoothstep(0.025, 0.28, clampedZoom) * 0.13 +
		smoothstep(0.28, 1.3, clampedZoom) * 0.15 +
		smoothstep(1.3, MAX_RADIAL_ZOOM, clampedZoom) * 0.08
	);
}

export function nodeSizeContrast(zoom: number): number {
	const clampedZoom = clampNumber(zoom, MIN_RADIAL_ZOOM, MAX_RADIAL_ZOOM);
	return (
		0.4 +
		smoothstep(0.025, 0.28, clampedZoom) * 0.28 +
		smoothstep(0.28, 1.25, clampedZoom) * 0.44 +
		smoothstep(1.25, MAX_RADIAL_ZOOM, clampedZoom) * 0.58
	);
}

export function nodeMinPoint(zoom: number): number {
	const clampedZoom = clampNumber(zoom, MIN_RADIAL_ZOOM, MAX_RADIAL_ZOOM);
	return 4.6 + smoothstep(0.02, 0.22, clampedZoom) * 0.2;
}

export function nodeMaxPoint(zoom: number): number {
	const clampedZoom = clampNumber(zoom, MIN_RADIAL_ZOOM, MAX_RADIAL_ZOOM);
	return (
		30 +
		smoothstep(0.025, 0.42, clampedZoom) * 24 +
		smoothstep(0.42, 1.6, clampedZoom) * 30 +
		smoothstep(1.6, MAX_RADIAL_ZOOM, clampedZoom) * 28
	);
}

export function smoothstep(edge0: number, edge1: number, value: number): number {
	if (edge0 === edge1) return value >= edge1 ? 1 : 0;
	const t = clampNumber((value - edge0) / (edge1 - edge0), 0, 1);
	return t * t * (3 - 2 * t);
}

export function clampNumber(value: number, min: number, max: number): number {
	if (!Number.isFinite(value)) return min;
	return Math.min(max, Math.max(min, value));
}
