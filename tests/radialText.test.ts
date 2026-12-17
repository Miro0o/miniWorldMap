import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RadialLabelLayer } from '../src/render/RadialLabelLayer';
import type { PlacedLabel } from '../src/render/radialLabelPlacement';
import { wrapRadialText, type TextFrame } from '../src/render/radialText';
import type { WorldNode } from '../src/world/types';

const view = { width: 900, height: 600, centerX: 0, centerY: 0, zoom: 1, rotation: 0 };

function labels(title: string, x = 100): PlacedLabel[] {
	return Array.from({ length: 300 }, (_, i) => ({
		node: { id: title + i, title: title + i } as WorldNode,
		x, y: i, maxWidth: 120, fontSize: 12, opacity: 0.96, strong: i < 36, direct: true, dim: false, root: false, active: false,
	}));
}

function layerFixture() {
	const worker = {
		postMessage: vi.fn<(job: TextFrame) => void>(), terminate: vi.fn(),
		onmessage: vi.fn<(event: { data: { close(): void } }) => void>(),
		onmessageerror: () => {},
	};
	vi.stubGlobal('OffscreenCanvas', class {});
	vi.stubGlobal('Worker', class { constructor() { return worker; } });
	const context = {
		drawImage: vi.fn(), clearRect: vi.fn(), setTransform: vi.fn(), fillText: vi.fn(),
		measureText: (text: string) => ({ width: text.length * 6 }),
	};
	const element = { style: {}, hidden: false, getContext: () => context, remove: vi.fn(), width: 0, height: 0 };
	const ownerDocument = {
		defaultView: {
			devicePixelRatio: 2,
			getComputedStyle: () => ({ fontFamily: 'sans-serif', color: 'white', fontWeight: '400', getPropertyValue: () => '' }),
		},
		createElement: () => Object.assign(element, { ownerDocument }),
	};
	const root = { ownerDocument, createDiv: () => ({ style: {}, setText() {}, remove() {} }), prepend: vi.fn(), empty: vi.fn() };
	const elements = new Map<string, HTMLElement>();
	const layer = new RadialLabelLayer(root as unknown as HTMLElement, elements);
	const finish = () => {
		const bitmap = { close: vi.fn() };
		worker.onmessage({ data: bitmap });
		expect(bitmap.close).toHaveBeenCalledOnce();
		return bitmap;
	};
	return { worker, context, element, elements, layer, finish };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal('window', globalThis);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('dense radial text layer', () => {
	it('discards paints from the previous angle and reuses text on a rotated pan', () => {
		const { worker, layer, element, context, finish } = layerFixture();
		const selection = new Set(['active']);
		layer.draw(labels('n'), view, selection);
		finish();
		layer.draw(labels('n'), { ...view, rotation: 0.1 }, selection);
		expect(element.hidden).toBe(true);
		const rotated = { ...view, rotation: Math.PI / 2 };
		layer.draw(labels('n'), rotated, selection);
		finish();
		expect(element.hidden).toBe(true);
		expect(context.drawImage).toHaveBeenCalledOnce();
		finish();
		expect(element.hidden).toBe(false);
		layer.draw(labels('n', 90), { ...rotated, centerY: 10 }, selection);
		expect(worker.postMessage).toHaveBeenCalledTimes(3);
		expect(element.style).toMatchObject({ transform: 'translate(-10px, 0px) scale(1)' });
		layer.reset();
	});

	it('shows the active name immediately and omits it from the background canvas', () => {
		const { worker, layer, elements, finish } = layerFixture();
		const batch = labels('note');
		batch[10]!.active = true;
		layer.draw(batch, view, new Set(['note10']));
		expect([...elements.keys()]).toEqual(['note10']);
		expect(elements.get('note10')!.className).toContain('is-active');
		const { items } = worker.postMessage.mock.calls[0]![0];
		expect(items).toHaveLength(batch.length - 1);
		expect(items.some((item) => item.title === 'note10')).toBe(false);
		finish();
		expect([...elements.keys()]).toEqual(['note10']);
		layer.reset();
	});

	it('paints only the latest selection after a burst and closes obsolete frames', () => {
		const { worker, context, layer, finish, element } = layerFixture();
		for (const prefix of ['first', 'skipped', 'last']) layer.draw(labels(prefix), view, new Set([prefix]));
		expect(worker.postMessage).toHaveBeenCalledOnce();
		finish();
		expect(context.drawImage).not.toHaveBeenCalled();
		expect(element.hidden).toBe(true);
		expect(worker.postMessage).toHaveBeenCalledTimes(2);
		const request = worker.postMessage.mock.calls[1]![0];
		expect(request.items.map((item) => item.title)).toEqual(labels('last').map((label) => label.node.title));
		expect(request.ratio).toBe(2);
		const bitmap = finish();
		expect(context.drawImage).toHaveBeenCalledWith(bitmap, 0, 0);
		expect(element.hidden).toBe(false);
		layer.reset();
		expect(worker.terminate).toHaveBeenCalledOnce();
		expect(element.width).toBe(0);
		expect(element.remove).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('reuses translated text, discards late replies after hiding and releases idle surfaces', () => {
		const { worker, context, layer, finish, element } = layerFixture();
		const selection = new Set(['active']);
		layer.draw(labels('a'), view, selection);
		finish();
		layer.draw(labels('a', 90), { ...view, centerX: 10 }, selection);
		expect(worker.postMessage).toHaveBeenCalledOnce();
		layer.draw(labels('a'), { ...view, zoom: 2 }, selection);
		expect(worker.postMessage).toHaveBeenCalledTimes(2);
		layer.draw([], view, new Set());
		finish();
		expect(element.hidden).toBe(true);
		expect(context.drawImage).toHaveBeenCalledOnce();
		layer.draw(labels('a'), view, selection);
		expect(element.hidden).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
		layer.draw([], view, new Set());
		vi.runAllTimers();
		expect(worker.terminate).toHaveBeenCalledOnce();
		expect(element.remove).toHaveBeenCalledOnce();
	});

	it.each(['error', 'timeout'] as const)('uses the same complete draw list after a worker %s', (reason) => {
		const { worker, context, layer, finish } = layerFixture();
		layer.draw(labels('a'), view, new Set());
		layer.draw(labels('b'), view, new Set());
		if (reason === 'error') worker.onmessageerror();
		else vi.runAllTimers();
		expect(worker.terminate).toHaveBeenCalledOnce();
		expect(context.fillText.mock.calls.map(([text]) => text)).toEqual(labels('b').map((label) => label.node.title));
		finish();
		expect(context.drawImage).not.toHaveBeenCalled();
		layer.reset();
	});

	it('wraps long multilingual names without truncation or breaking joined glyphs', () => {
		const length = (value: string) => Array.from(value).length;
		expect(wrapRadialText('  one   two  three ', 7, length)).toEqual(['one two', 'three']);
		expect(wrapRadialText('中文测试', 2, length)).toEqual(['中文', '测试']);
		expect(wrapRadialText('á👩‍💻x', 1, length)).toEqual(['á', '👩‍💻', 'x']);
	});
});
