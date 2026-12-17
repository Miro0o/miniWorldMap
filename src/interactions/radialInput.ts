import type { RadialRenderer } from '../render/RadialRenderer';
import { RadialTransform, type RadialCameraView } from '../render/radialCamera';

interface Handlers {
	rotated(rotation: number): void;
	hover(x: number, y: number): void;
	leave(): void;
	click(x: number, y: number, event: PointerEvent): void;
	doubleClick(x: number, y: number, event: MouseEvent): void;
	menu(x: number, y: number, event: MouseEvent): void;
}

interface Drag extends RadialCameraView {
	pointerId: number;
	startX: number;
	startY: number;
	moved: boolean;
	pivot?: { x: number; y: number; startAngle: number | null };
}

function pointerAngle(dx: number, dy: number): number | null {
	// Near the pivot even a one-pixel movement can reverse the direction.
	return Math.hypot(dx, dy) < 8 ? null : Math.atan2(dy, dx);
}

/** Compose all wheel deltas about their own anchors, but commit the camera
 * and pick the latest pointer position only once per animation frame. */
export function bindRadialInput(renderer: RadialRenderer, handlers: Handlers): () => void {
	const canvas = renderer.domElement;
	const win = canvas.ownerDocument?.defaultView ?? window;
	let drag: Drag | null = null;
	let frame = 0;
	let camera: RadialCameraView | null = null;
	let pointer: { x: number; y: number } | null = null;

	function flush() {
		if (frame) win.cancelAnimationFrame(frame);
		frame = 0;
		const view = camera, point = pointer;
		camera = pointer = null;
		if (view && point) renderer.beginRenderBatch();
		try {
			if (view) {
				renderer.setView(view.centerX, view.centerY, view.zoom, view.rotation);
				if (drag?.pivot) handlers.rotated(renderer.getView().rotation);
			}
			if (point) {
				const rect = canvas.getBoundingClientRect();
				handlers.hover(point.x - rect.left, point.y - rect.top);
			}
		} finally {
			if (view && point) renderer.endRenderBatch();
		}
	}
	function schedule() {
		if (frame) return;
		if (!win.requestAnimationFrame) return flush();
		frame = win.requestAnimationFrame(flush);
	}
	function onWheel(event: WheelEvent) {
		event.preventDefault();
		const rect = canvas.getBoundingClientRect();
		const view = camera ?? renderer.getView();
		const zoom = renderer.clampZoom(view.zoom * Math.pow(1.45, -event.deltaY / 120));
		const shift = new RadialTransform(view.rotation, 1 / view.zoom - 1 / zoom);
		const dx = event.clientX - rect.left - rect.width / 2, dy = event.clientY - rect.top - rect.height / 2;
		camera = {
			...view, zoom,
			centerX: view.centerX + shift.x(dx, dy),
			centerY: view.centerY + shift.y(dx, dy),
		};
		schedule();
	}
	function onDown(event: PointerEvent) {
		if (event.button !== 0 || drag) return;
		flush();
		canvas.focus();
		drag = { ...renderer.getView(), pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, moved: false };
		if (event.shiftKey) {
			const rect = canvas.getBoundingClientRect();
			const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
			drag.pivot = { x, y, startAngle: pointerAngle(event.clientX - x, event.clientY - y) };
		}
		canvas.setPointerCapture?.(event.pointerId);
	}
	function onMove(event: PointerEvent) {
		if (drag) {
			if (event.pointerId !== drag.pointerId) return;
			const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
			drag.moved ||= Math.hypot(dx, dy) > 3;
			const view = camera ?? renderer.getView();
			if (drag.pivot) {
				const pivot = drag.pivot;
				const angle = pointerAngle(event.clientX - pivot.x, event.clientY - pivot.y);
				if (!drag.moved || angle === null) return;
				pivot.startAngle ??= angle;
				camera = { ...view, rotation: drag.rotation + (angle - pivot.startAngle) };
			} else {
				const world = new RadialTransform(view.rotation, 1 / view.zoom);
				camera = { ...view, centerX: drag.centerX - world.x(dx, dy), centerY: drag.centerY - world.y(dx, dy) };
			}
		} else {
			pointer = { x: event.clientX, y: event.clientY };
		}
		schedule();
	}
	function onUp(event: PointerEvent) {
		if (!drag || event.pointerId !== drag.pointerId) return;
		const moved = drag.moved;
		if (moved && drag.pivot) pointer = { x: event.clientX, y: event.clientY };
		flush();
		drag = null;
		canvas.releasePointerCapture?.(event.pointerId);
		if (moved) return;
		const rect = canvas.getBoundingClientRect();
		handlers.click(event.clientX - rect.left, event.clientY - rect.top, event);
	}
	function reset() {
		if (frame) win.cancelAnimationFrame(frame);
		frame = 0;
		camera = pointer = drag = null;
	}
	function onCancel(event: PointerEvent) {
		if (drag?.pointerId === event.pointerId) reset();
	}
	function onLeave() {
		if (drag) return;
		pointer = null;
		handlers.leave();
	}
	function onAction(event: MouseEvent) {
		flush();
		const rect = canvas.getBoundingClientRect();
		const handle = event.type === 'dblclick' ? handlers.doubleClick : handlers.menu;
		handle(event.clientX - rect.left, event.clientY - rect.top, event);
	}
	const unsubscribe: (() => void)[] = [];
	function listen<K extends keyof HTMLElementEventMap>(type: K, handle: (event: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) {
		canvas.addEventListener(type, handle, options);
		unsubscribe.push(() => canvas.removeEventListener(type, handle, options));
	}
	listen('wheel', onWheel, { passive: false });
	listen('pointerdown', onDown);
	listen('pointermove', onMove);
	listen('pointerup', onUp);
	listen('pointercancel', onCancel);
	listen('lostpointercapture', onCancel);
	listen('pointerleave', onLeave);
	listen('dblclick', onAction);
	listen('contextmenu', onAction);
	return () => {
		reset();
		for (const remove of unsubscribe) remove();
	};
}
