import { BufferAttribute, BufferGeometry, DynamicDrawUsage, LineBasicMaterial, LineSegments } from 'three';
import type { RadialLayout } from '../layout/radial/types';
import type { RadialPalette } from './radialAppearance';
import type { LabelView } from './radialLabelPlacement';

const TAU = Math.PI * 2;

/** The dash pattern belongs to the map. The cost of approximating an arc
 * belongs to the viewport, even when a world radius spans millions of units. */
export class RadialRingGuides extends LineSegments<BufferGeometry, LineBasicMaterial> {
	private readonly vertices: number[] = [];

	constructor(palette: RadialPalette) {
		super(new BufferGeometry(), new LineBasicMaterial({
			color: palette.ring, transparent: true, opacity: palette.ringOpacity, depthWrite: false,
		}));
		this.frustumCulled = false;
	}

	update(layout: RadialLayout, view: LabelView, depthLimit: number): void {
		const cx = layout.centerX - view.centerX, cy = layout.centerY - view.centerY;
		const distance = Math.hypot(cx, cy);
		const extent = (Math.hypot(view.width, view.height) / 2 + 2) / view.zoom;
		this.position.set(view.centerX, view.centerY, -3);
		const vertices = this.vertices;
		vertices.length = 0;
		for (const { depth, radius } of layout.rings) {
			if (depth > depthLimit || !Number.isFinite(radius) || radius <= 0 || Math.abs(radius - distance) > extent) continue;
			const steps = Math.max(96, Math.ceil(radius / 16));
			const dash = Math.max(3, Math.round(steps / 72));
			// Bound the chord error to 0.125 CSS pixels. For very large circles
			// intersect each dash with the view's enclosing disc before tessellation.
			const step = 1 / Math.sqrt(radius * view.zoom);
			const center = Math.atan2(-cy, -cx);
			const reach = distance <= extent ? Math.PI : Math.asin(extent / distance);
			for (let i = depth % 2 === 0 ? 0 : dash; i < steps; i += 2 * dash) {
				let from = TAU * i / steps, to = TAU * Math.min(i + dash, steps) / steps;
				if (distance > extent) {
					const angle = center + TAU * Math.round(((from + to) / 2 - center) / TAU);
					from = Math.max(from, angle - reach);
					to = Math.min(to, angle + reach);
					if (to <= from) continue;
				}
				const segments = Math.ceil((to - from) / step);
				let x = cx + Math.cos(from) * radius, y = cy + Math.sin(from) * radius;
				for (let j = 1; j <= segments; j++) {
					const angle = from + (to - from) * j / segments;
					const nx = cx + Math.cos(angle) * radius, ny = cy + Math.sin(angle) * radius;
					vertices.push(x, y, 0, nx, ny, 0);
					x = nx;
					y = ny;
				}
			}
		}
		this.visible = vertices.length > 0;
		if (!this.visible) return;
		let buffer = this.geometry.getAttribute('position') as BufferAttribute | undefined;
		if (!buffer || buffer.array.length < vertices.length) {
			this.geometry.dispose();
			this.geometry = new BufferGeometry();
			buffer = new BufferAttribute(new Float32Array(3 * 2 ** Math.ceil(Math.log2(vertices.length / 3))), 3).setUsage(DynamicDrawUsage);
			this.geometry.setAttribute('position', buffer);
		}
		buffer.array.set(vertices);
		buffer.clearUpdateRanges();
		buffer.addUpdateRange(0, vertices.length);
		buffer.needsUpdate = true;
		this.geometry.setDrawRange(0, vertices.length / 3);
	}
}
