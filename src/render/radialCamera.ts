export interface RadialCameraView {
	centerX: number;
	centerY: number;
	zoom: number;
	/** Clockwise map rotation in radians, around the viewport center. */
	rotation: number;
}

export function normalizeRotation(radians: number): number {
	if (!Number.isFinite(radians)) return 0;
	const turn = 2 * Math.PI;
	const angle = radians % turn;
	if (angle > Math.PI) return angle - turn;
	if (angle < -Math.PI) return angle + turn;
	return angle;
}

/** Map Y points up, screen Y points down. With this reflection the same
 * matrix maps offsets both ways, using reciprocal scales for the inverse. */
export class RadialTransform {
	private readonly cos: number;
	private readonly sin: number;

	constructor(rotation: number, scale: number) {
		this.cos = Math.cos(rotation) * scale;
		this.sin = Math.sin(rotation) * scale;
	}

	x(dx: number, dy: number): number { return this.cos * dx + this.sin * dy; }
	y(dx: number, dy: number): number { return this.sin * dx - this.cos * dy; }
}
