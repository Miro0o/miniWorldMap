import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { mergeSettings } from '../src/settings';
import { Radial2DController } from '../src/view/Radial2DController';

const controllers: Radial2DController[] = [];
beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal('window', {
		setTimeout, clearTimeout, cancelAnimationFrame: clearTimeout,
		requestAnimationFrame: (callback: () => void) => setTimeout(callback, 16),
	});
});
afterEach(() => {
	for (const controller of controllers.splice(0)) controller.dispose();
	vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

function fixture() {
	const handlers = new Map<string, (event: PointerEvent) => void>();
	const canvas = {
		addEventListener: (name: string, callback: (event: PointerEvent) => void) => handlers.set(name, callback),
		removeEventListener: (name: string) => handlers.delete(name),
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
		focus() {}, setPointerCapture() {}, releasePointerCapture() {},
	};
	const view = { centerX: 0, centerY: 0, zoom: 1, rotation: 0 };
	const setView = vi.fn((centerX: number, centerY: number, zoom: number, rotation = view.rotation) => Object.assign(view, { centerX, centerY, zoom, rotation }));
	const activate = vi.fn(), hover = vi.fn(), rotated = vi.fn();
	const controller = new Radial2DController({} as App, { empty() {}, removeClass() {} } as unknown as HTMLElement,
		mergeSettings(null), () => {}, () => {}, () => {});
	controllers.push(controller);
	controller.load();
	Object.assign(controller, {
		renderer: { domElement: canvas, getView: () => ({ ...view }), setView, clampZoom: (zoom: number) => zoom,
			beginRenderBatch() {}, endRenderBatch() {}, dispose() {} },
		activateAt: activate, updateHover: hover, syncRotationControl: rotated,
	});
	(controller as unknown as { bindRendererEvents(): void }).bindRendererEvents();
	const emit = (name: string, pointerId = 1, clientX = 0, clientY = 0, button = 0, shiftKey = false) => {
		handlers.get(name)?.({ pointerId, clientX, clientY, button, shiftKey } as PointerEvent);
	};
	const wheel = (clientX: number, clientY: number, deltaY: number) => {
		handlers.get('wheel')?.({ clientX, clientY, deltaY, preventDefault() {} } as unknown as PointerEvent);
	};
	return { emit, activate, hover, rotated, view, setView, wheel, controller };
}

describe('2D pointer lifecycle', () => {
	it('turns an upward path down with a Shift drag and preserves the camera center and zoom', () => {
		const { emit, view, activate, hover, rotated, setView } = fixture();
		Object.assign(view, { centerX: 120, centerY: -70, zoom: 2 });
		emit('pointerdown', 1, 400, 100, 0, true);
		emit('pointermove', 1, 500, 150);
		emit('pointermove', 1, 600, 300);
		vi.advanceTimersByTime(16);
		expect(setView).toHaveBeenCalledOnce();
		expect(rotated).toHaveBeenLastCalledWith(Math.PI / 2);
		emit('pointermove', 1, 400, 500);
		emit('pointerup', 1, 400, 500);
		expect(view).toEqual({ centerX: 120, centerY: -70, zoom: 2, rotation: Math.PI });
		expect(hover).toHaveBeenCalledExactlyOnceWith(400, 500);
		expect(activate).not.toHaveBeenCalled();
	});

	it('pans in screen directions and keeps the wheel anchor fixed on a rotated map', () => {
		const { emit, view, wheel } = fixture();
		Object.assign(view, { rotation: Math.PI / 2, zoom: 2 });
		emit('pointerdown');
		emit('pointermove', 1, 40, 20);
		emit('pointerup', 1, 40, 20);
		expect(view.centerX).toBeCloseTo(-10);
		expect(view.centerY).toBeCloseTo(-20);
		// At 90° clockwise, +world X points down and +world Y points right.
		wheel(500, 360, -120);
		vi.advanceTimersByTime(16);
		expect(view.rotation).toBe(Math.PI / 2);
		expect(view.zoom).toBeCloseTo(2.9);
		expect((30 - view.centerY) * view.zoom).toBeCloseTo(100);
		expect((20 - view.centerX) * view.zoom).toBeCloseTo(60);
	});

	it('composes wheel events around their individual anchors with one camera update', () => {
		const { wheel, view, setView } = fixture();
		wheel(500, 310, -120);
		wheel(300, 390, 120);
		expect(setView).not.toHaveBeenCalled();
		vi.advanceTimersByTime(16);
		expect(setView).toHaveBeenCalledOnce();
		expect(view.zoom).toBeCloseTo(1);
		expect(view.centerX).toBeCloseTo(200 * (1 - 1 / 1.45));
		expect(view.centerY).toBeCloseTo(80 * (1 - 1 / 1.45));
	});

	it('samples the last hover, flushes before a click and cancels pending work on unload', () => {
		const { emit, hover, activate, controller } = fixture();
		for (let i = 0; i < 100; i++) emit('pointermove', 1, i, i);
		expect(hover).not.toHaveBeenCalled();
		vi.advanceTimersByTime(16);
		expect(hover).toHaveBeenCalledExactlyOnceWith(99, 99);
		emit('pointermove', 1, 50, 40);
		emit('pointerdown', 1, 50, 40);
		emit('pointerup', 1, 50, 40);
		expect(hover).toHaveBeenLastCalledWith(50, 40);
		expect(activate).toHaveBeenCalledOnce();
		emit('pointermove');
		controller.unload();
		vi.runAllTimers();
		expect(hover).toHaveBeenCalledTimes(2);
	});

	it.each(['pointercancel', 'lostpointercapture'])('cancels queued movement on %s and allows a new drag', (event) => {
		const { emit, activate, view, setView } = fixture();
		emit('pointerdown');
		emit('pointermove', 1, 40, 20);
		emit(event);
		vi.runAllTimers();
		emit('pointermove', 1, 90, 50);
		emit('pointerup', 1, 90, 50);
		vi.runAllTimers();
		expect(setView).not.toHaveBeenCalled();
		expect(activate).not.toHaveBeenCalled();
		emit('pointerdown');
		emit('pointermove', 1, 10, 20);
		emit('pointerup', 1, 10, 20);
		expect(view).toEqual({ centerX: -10, centerY: 20, zoom: 1, rotation: 0 });
		expect(activate).not.toHaveBeenCalled();
	});

	it('keeps another pointer from moving or releasing the active drag', () => {
		const { emit, activate, view } = fixture();
		emit('pointerdown');
		emit('pointerdown', 2, 100, 100);
		emit('pointermove', 2, 200, 200);
		emit('pointerup', 2, 200, 200);
		emit('pointercancel', 2);
		emit('pointermove', 1, 10, 20);
		emit('pointerup', 1, 10, 20);
		expect(view).toEqual({ centerX: -10, centerY: 20, zoom: 1, rotation: 0 });
		expect(activate).not.toHaveBeenCalled();
	});

	it('activates a primary click once and ignores an unmatched secondary release', () => {
		const { emit, activate } = fixture();
		emit('pointerdown', 1, 0, 0, 2);
		emit('pointerup', 1, 0, 0, 2);
		expect(activate).not.toHaveBeenCalled();
		emit('pointerdown'); emit('pointerup');
		expect(activate).toHaveBeenCalledOnce();
	});
});
