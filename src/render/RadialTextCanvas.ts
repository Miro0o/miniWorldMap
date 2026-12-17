import workerSource from 'worker:./radialTextWorker.ts';
import { RadialTransform } from './radialCamera';
import type { LabelView, PlacedLabel } from './radialLabelPlacement';
import { PAN_MARGIN, RadialTextPainter, type TextFrame, type TextStyle } from './radialText';

interface Job {
	frame: TextFrame;
	selection: ReadonlySet<string>;
}

// Rotating a cached bitmap would also turn the glyphs. Wait for upright text
// at the new node positions, including when the old paint is still in flight.
function canTransform(job: Job | null, next: Job): boolean {
	return job?.selection === next.selection && job.frame.view.rotation === next.frame.view.rotation;
}

export function radialTextStyle(root: HTMLElement): TextStyle {
	const probe = root.createDiv({ cls: 'mwm-radial-label' });
	const css = root.ownerDocument.defaultView!.getComputedStyle(probe);
	const style = {
		family: css.fontFamily, color: css.color, weight: css.fontWeight,
		shadow: css.getPropertyValue('--mwm-radial-label-shadow').trim() || 'rgba(0,0,0,0.92)',
		padding: css.boxSizing === 'border-box' ? 6 : 0,
	};
	probe.remove();
	return style;
}

/** A dense path uses one composited canvas. Keep at most one worker paint
 * in flight and the newest requested frame. No queue of obsolete bitmaps. */
export class RadialTextCanvas {
	private readonly style: TextStyle;
	private worker: Worker | null = null;
	private paintTimer: number | null = null;
	private local: RadialTextPainter | null = null;
	private painting: Job | null = null;
	private requested: Job | null = null;
	private displayed: Job | null = null;

	static create(root: HTMLElement): RadialTextCanvas | null {
		const element = root.ownerDocument?.createElement('canvas');
		const context = element?.getContext('2d');
		if (!context) return null;
		element.className = 'mwm-radial-text-canvas';
		element.style.left = element.style.top = -PAN_MARGIN + 'px';
		root.prepend(element);
		return new RadialTextCanvas(element, context, root);
	}

	private constructor(readonly element: HTMLCanvasElement, private readonly ctx: CanvasRenderingContext2D, root: HTMLElement) {
		this.style = radialTextStyle(root);
		if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return;
		let url = '';
		try {
			url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
			this.worker = new Worker(url);
			this.worker.onmessage = (event: MessageEvent<ImageBitmap>) => this.receive(event.data);
			this.worker.onerror = (event) => {
				event.preventDefault();
				this.fallback();
			};
			this.worker.onmessageerror = () => this.fallback();
		} catch {
			this.fallback();
		} finally {
			if (url) URL.revokeObjectURL(url);
		}
	}

	draw(labels: readonly PlacedLabel[], count: number, view: LabelView, selection: ReadonlySet<string>): void {
		const ratio = Math.min(this.element.ownerDocument.defaultView?.devicePixelRatio || 1, 2);
		const frame: TextFrame = {
			ratio, view, items: [], style: this.style,
			width: Math.ceil((view.width + 2 * PAN_MARGIN) * ratio),
			height: Math.ceil((view.height + 2 * PAN_MARGIN) * ratio),
		};
		for (let i = 0; i < count; i++) {
			const { root, active, node, x, y, fontSize, maxWidth, strong, opacity } = labels[i]!;
			if (!root && !active) frame.items.push({ title: node.title, x, y, fontSize, maxWidth, strong, opacity });
		}
		this.requested = { frame, selection };
		if (canTransform(this.displayed, this.requested)) {
			if (this.transform(frame)) return;
		} else {
			this.element.hidden = true;
		}
		if (!this.painting) this.submit(this.requested);
	}

	hide(): void {
		this.requested = null;
		this.element.hidden = true;
	}

	dispose(): void {
		this.hide();
		this.stopWorker();
		this.displayed = null;
		this.local = null;
		this.element.remove();
		this.element.width = this.element.height = 0;
	}

	private submit(job: Job): void {
		if (this.worker) {
			this.painting = job;
			try {
				this.paintTimer = window.setTimeout(() => this.fallback(), 10_000);
				this.worker.postMessage(job.frame);
			} catch {
				this.fallback();
			}
			return;
		}
		this.resize(job.frame);
		this.local ??= new RadialTextPainter();
		this.local.paint(this.ctx, job.frame);
		this.displayed = job;
		this.transform(job.frame);
	}

	private finishPaint(): void {
		if (this.paintTimer !== null) window.clearTimeout(this.paintTimer);
		this.paintTimer = null;
		this.painting = null;
	}

	private stopWorker(): void {
		this.worker?.terminate();
		this.worker = null;
		this.finishPaint();
	}

	private fallback(): void {
		this.stopWorker();
		if (this.requested) this.submit(this.requested);
	}

	private receive(bitmap: ImageBitmap): void {
		const job = this.painting, latest = this.requested;
		this.finishPaint();
		try {
			if (!latest || !job) return;
			if (canTransform(this.displayed, latest) && this.transform(latest.frame)) return;
			if (canTransform(job, latest)) {
				this.resize(job.frame);
				this.ctx.clearRect(0, 0, job.frame.width, job.frame.height);
				this.ctx.drawImage(bitmap, 0, 0);
				this.displayed = job;
				if (this.transform(latest.frame)) return;
			}
			this.submit(latest);
		} finally {
			bitmap.close();
		}
	}

	private resize(frame: TextFrame): void {
		const el = this.element;
		if (el.width !== frame.width) el.width = frame.width;
		if (el.height !== frame.height) el.height = frame.height;
		el.style.width = frame.width / frame.ratio + 'px';
		el.style.height = frame.height / frame.ratio + 'px';
	}

	/** Keep the current image anchored during a zoom. A pure translation
	 * inside the margin needs no new paint if the same names remain visible. */
	private transform(next: TextFrame): boolean {
		const current = this.displayed!.frame;
		const a = current.view, b = next.view;
		const scale = b.zoom / a.zoom;
		const screen = new RadialTransform(b.rotation, b.zoom);
		const x = a.centerX - b.centerX, y = a.centerY - b.centerY;
		const dx = screen.x(x, y) + b.width / 2 + PAN_MARGIN - scale * (a.width / 2 + PAN_MARGIN);
		const dy = screen.y(x, y) + b.height / 2 + PAN_MARGIN - scale * (a.height / 2 + PAN_MARGIN);
		this.element.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
		this.element.hidden = false;
		if (current === next) return true;
		if (scale !== 1 || current.ratio !== next.ratio || current.width !== next.width || current.height !== next.height
			|| Math.max(Math.abs(dx), Math.abs(dy)) > PAN_MARGIN || current.items.length !== next.items.length) return false;
		return current.items.every((item, i) => {
			const other = next.items[i]!;
			return item.title === other.title && item.strong === other.strong && item.maxWidth === other.maxWidth && item.opacity === other.opacity
				&& item.fontSize === other.fontSize && Math.abs(item.x + dx - other.x) < 0.001 && Math.abs(item.y + dy - other.y) < 0.001;
		});
	}
}
