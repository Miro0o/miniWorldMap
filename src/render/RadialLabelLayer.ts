import type { LabelView, PlacedLabel, RadialLabelFont } from './radialLabelPlacement';
import { RadialTextCanvas, radialTextStyle } from './RadialTextCanvas';

// Both drawing backends consume the same list after label collision checks.
const BATCH_SIZE = 192;
const IDLE_RELEASE_MS = 10_000;

export class RadialLabelLayer {
	private canvas: RadialTextCanvas | null = null;
	private releaseTimer: number | null = null;
	private readonly retained = new Set<string>();

	constructor(private readonly root: HTMLElement, private readonly elements: Map<string, HTMLElement>) {}

	// Sample the interface font once per style. Reuse advances in em units
	// across zoom levels instead of reading layout or measuring every title.
	measureHighlightFont(): RadialLabelFont | undefined {
		const doc = this.root.ownerDocument;
		if (!doc?.defaultView) return;
		const ctx = doc.createElement('canvas').getContext('2d');
		if (!ctx) return;
		const { family, padding } = radialTextStyle(this.root);
		ctx.font = '600 12px ' + family;
		const widths = new Float32Array(127);
		for (let code = 32; code < widths.length; code++) {
			widths[code] = ctx.measureText(String.fromCharCode(code)).width / 12;
		}
		return { widths, padding };
	}

	draw(labels: readonly PlacedLabel[], view: LabelView, selection: ReadonlySet<string>): void {
		let direct = 0;
		while (direct < labels.length && labels[direct]!.direct) direct++;
		if (direct >= BATCH_SIZE && !this.canvas) this.canvas = RadialTextCanvas.create(this.root);
		const batched = direct >= BATCH_SIZE && this.canvas;
		if (batched) {
			this.cancelRelease();
			batched.draw(labels, direct, view, selection);
		} else if (this.canvas && this.releaseTimer === null) {
			this.canvas.hide();
			// A brief hover excursion can reuse the last frame. Once paths stay
			// sparse release both the backing store and the worker's text cache.
			this.releaseTimer = window.setTimeout(() => this.releaseCanvas(), IDLE_RELEASE_MS);
		}

		// Root names retain their special outline and z-index. Automatic names
		// paint above required names in planner order, just like the CSS layer.
		this.retained.clear();
		let previous: HTMLElement | null = batched ? batched.element : null;
		for (const label of labels) {
			if (batched && label.direct && !label.root) continue;
			const { id, title } = label.node;
			this.retained.add(id);
			let el = this.elements.get(id);
			if (!el) {
				el = this.root.createDiv();
				el.setText(title);
				this.elements.set(id, el);
			}
			const cls = 'mwm-radial-label' + (label.root ? ' is-root' : label.strong ? ' is-strong' : '') + (label.dim ? ' is-dim' : '');
			if (el.className !== cls) el.className = cls;
			const style = el.style;
			const size = String(Number(label.fontSize.toFixed(2))) + 'px';
			const maxWidth = label.maxWidth + 'px';
			const opacity = String(label.opacity);
			const transform = `translate3d(${label.x.toFixed(1)}px, ${label.y.toFixed(1)}px, 0)`;
			if (style.fontSize !== size) style.fontSize = size;
			if (style.maxWidth !== maxWidth) style.maxWidth = maxWidth;
			if (style.opacity !== opacity) style.opacity = opacity;
			if (style.transform !== transform) style.transform = transform;
			if (el.previousElementSibling !== previous && this.root.insertBefore) {
				this.root.insertBefore(el, previous ? previous.nextSibling : this.root.firstChild);
			}
			previous = el;
		}
		for (const [id, el] of this.elements) {
			if (this.retained.has(id)) continue;
			el.remove();
			this.elements.delete(id);
		}
	}

	private cancelRelease(): void {
		if (this.releaseTimer === null) return;
		window.clearTimeout(this.releaseTimer);
		this.releaseTimer = null;
	}

	releaseCanvas(): boolean {
		if (!this.canvas) return false;
		this.cancelRelease();
		this.canvas.dispose();
		this.canvas = null;
		return true;
	}

	reset(): void {
		this.releaseCanvas();
		this.retained.clear();
		this.elements.clear();
		this.root.empty();
	}
}
