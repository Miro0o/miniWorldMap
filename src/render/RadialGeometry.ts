import { BufferAttribute, BufferGeometry, DynamicDrawUsage } from 'three';

/** Immutable positions and colors for a whole scene. The reveal animation
 * changes only the list of vertex indices, preserving the original draw order
 * even when a routed link contains many line segments. */
export class RadialGeometry extends BufferGeometry {
	readonly depths: Float32Array;

	constructor(vertexCount: number) {
		super();
		this.depths = new Float32Array(vertexCount);
	}

	reveal(limit: number): void {
		if (!this.index && !Number.isFinite(limit)) return;
		const index = this.index ?? new BufferAttribute(new Uint32Array(this.depths.length), 1).setUsage(DynamicDrawUsage);
		if (!this.index) this.setIndex(index);
		let count = 0;
		for (let i = 0; i < this.depths.length; i++) {
			if (this.depths[i]! <= limit) index.array[count++] = i;
		}
		this.setDrawRange(0, count);
		index.clearUpdateRanges();
		if (count) {
			index.addUpdateRange(0, count);
			index.needsUpdate = true;
		}
	}
}
