import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { Events, TFile, TFolder } from './helpers/obsidian';
import { mergeSettings } from '../src/settings';
import type { RadialLayout } from '../src/layout/radial/layoutRadial';
import type { RadialRenderer } from '../src/render/RadialRenderer';
import type { WorldMapIndex } from '../src/world/WorldMapIndex';
import { Radial2DController } from '../src/view/Radial2DController';

vi.mock('../src/render/RadialRenderer', async (importOriginal) => ({
	...await importOriginal<typeof import('../src/render/RadialRenderer')>(),
	RadialRenderer: class {
		prepare() {} setLinkPickingEnabled() {} showLoadingMask() {} clearLoadingMask() {}
		setData() {} setActive() {} resize() {} dispose() {}
		beginRenderBatch() {} endRenderBatch() {} playRevealFromRoot() {}
		getView() { return { centerX: 0, centerY: 0, zoom: 1 }; }
		setView() {} fitToLayout() { return true; }
	},
}));

const controllers: Radial2DController[] = [];
beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal('window', {
		setTimeout, clearTimeout, cancelAnimationFrame: clearTimeout,
		requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
	});
});
afterEach(() => {
	for (const controller of controllers.splice(0)) controller.dispose();
	vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

function fixture() {
	const settings = mergeSettings(null);
	settings.radial.includeUnresolvedLinks = true;
	const root = new TFolder('', [new TFolder('A', [new TFile('A/one.md')]), new TFile('two.md')]);
	const metadataCache = Object.assign(new Events(), { resolvedLinks: { 'A/one.md': {} }, unresolvedLinks: {} });
	const app = {
		metadataCache,
		vault: Object.assign(new Events(), { getRoot: () => root, getName: () => 'test' }),
	} as unknown as App;
	const host = { clientWidth: 1200, clientHeight: 800 };
	const content = { empty() {}, addClass() {}, removeClass() {}, createDiv: () => host } as unknown as HTMLElement;
	const controller = new Radial2DController(app, content, settings, () => {}, () => {}, () => {});
	controllers.push(controller);
	controller.load();
	const internals = controller as unknown as { index: WorldMapIndex; renderer: RadialRenderer; renderPanel(): void };
	const stats = { setText: vi.fn(), setAttr: vi.fn() };
	const panel = { empty() {}, createDiv: () => panel, createEl: () => panel, addEventListener() {} };
	Object.assign(controller, {
		buildPanel() { Object.assign(controller, { statsEl: stats, panelBody: panel }); internals.renderPanel(); },
		buildFloatingControls() {}, bindRendererEvents() {}, renderViewPage() {},
	});
	const resolveLinks = () => {
		app.metadataCache.resolvedLinks['A/one.md'] = { 'two.md': 2 };
		app.metadataCache.unresolvedLinks['A/one.md'] = { missing: 1 };
		metadataCache.emit('resolved');
	};
	return { controller, internals, stats, metadataCache, resolveLinks, host };
}

function holdLayout(index: WorldMapIndex) {
	const compute = index.computation.layout.bind(index.computation);
	let finish!: (cancelled?: boolean) => void;
	const layout = vi.spyOn(index.computation, 'layout').mockImplementationOnce(async (graph, options) => {
		const result = await compute(graph, options);
		return new Promise<RadialLayout | null>((resolve) => {
			finish = (cancelled = false) => resolve(cancelled ? null : result);
		});
	});
	return { layout, finish: (cancelled?: boolean) => finish(cancelled) };
}

describe('first 2D map', () => {
	it('shows a loading state until the first graph is available', async () => {
		const { controller, stats } = fixture();
		const started = controller.start();
		expect(stats.setText).not.toHaveBeenCalledWith(expect.stringContaining('0 nodes / 0 links'));
		await vi.runAllTimersAsync(); await started;
		expect(stats.setText).toHaveBeenLastCalledWith('Current rendering: 4 nodes / 0 links');
	});

	it('prepares WebGL after startup and shows a single fitted scene before removing the mask', async () => {
		const { controller, internals } = fixture();
		const started = controller.start();
		const renderer = internals.renderer;
		const prepare = vi.spyOn(renderer, 'prepare');
		const upload = vi.spyOn(renderer, 'setData');
		const fit = vi.spyOn(renderer, 'fitToLayout');
		const reveal = vi.spyOn(renderer, 'playRevealFromRoot');
		const flush = vi.spyOn(renderer, 'endRenderBatch');
		const clear = vi.spyOn(renderer, 'clearLoadingMask');
		const pending = holdLayout(internals.index);
		await vi.advanceTimersByTimeAsync(10);
		expect(prepare).toHaveBeenCalledOnce();
		expect(upload).not.toHaveBeenCalled();
		expect(clear).not.toHaveBeenCalled();
		pending.finish();
		await started;
		expect(upload).toHaveBeenCalledOnce();
		expect(fit).toHaveBeenCalledOnce();
		expect(flush).toHaveBeenCalledOnce();
		expect(upload).toHaveBeenCalledBefore(fit);
		expect(fit).toHaveBeenCalledBefore(flush);
		expect(flush).toHaveBeenCalledBefore(clear);
		expect(clear).toHaveBeenCalledWith(true);
		expect(reveal).not.toHaveBeenCalled();

		flush.mockClear();
		controller.rebuild('manual');
		await vi.runAllTimersAsync();
		expect(reveal).toHaveBeenCalledOnce();
		expect(reveal).toHaveBeenCalledBefore(flush);
	});

	it('never uploads or fits the old graph when metadata resolves during layout', async () => {
		const { controller, internals, stats, resolveLinks } = fixture();
		const pending = holdLayout(internals.index);
		const started = controller.start();
		const upload = vi.spyOn(internals.renderer, 'setData');
		const fit = vi.spyOn(internals.renderer, 'fitToLayout');
		await vi.advanceTimersByTimeAsync(10);
		resolveLinks();
		pending.finish();
		await started;
		expect(controller.counts).toEqual({ nodes: 5, links: 2 });
		await vi.runAllTimersAsync();
		expect(upload).toHaveBeenCalledOnce();
		expect(upload.mock.calls[0]![0].linkEdges).toHaveLength(2);
		expect(fit).toHaveBeenCalledOnce();
		expect(stats.setText).not.toHaveBeenCalledWith('Current rendering: 4 nodes / 0 links');
		expect(stats.setText).toHaveBeenLastCalledWith('Current rendering: 5 nodes / 2 links');
	});

	it('keeps an unchanged layout running, then cancels it when a new link snapshot arrives', async () => {
		const { controller, internals, metadataCache, resolveLinks } = fixture();
		const pending = holdLayout(internals.index);
		const cancel = vi.spyOn(internals.index.computation, 'cancelLayout').mockImplementation(() => pending.finish(true));
		const started = controller.start();
		await vi.advanceTimersByTimeAsync(10);
		metadataCache.emit('resolved');
		await vi.advanceTimersByTimeAsync(700);
		expect(cancel).not.toHaveBeenCalled();
		expect(pending.layout).toHaveBeenCalledOnce();
		resolveLinks();
		await vi.runAllTimersAsync();
		expect(cancel).toHaveBeenCalledOnce();
		await started;
		expect(pending.layout).toHaveBeenCalledTimes(2);
		expect(controller.counts).toEqual({ nodes: 5, links: 2 });
	});

	it('finishes startup during continuous edits and catches up with the next refresh', async () => {
		const { controller, internals, metadataCache, resolveLinks } = fixture();
		const computation = internals.index.computation;
		const compute = computation.layout.bind(computation);
		const layout = vi.spyOn(computation, 'layout')
			.mockImplementationOnce(async (graph, options) => {
				const result = await compute(graph, options);
				resolveLinks();
				return result;
			})
			.mockImplementationOnce(async (graph, options) => {
				const result = await compute(graph, options);
				metadataCache.unresolvedLinks = {};
				metadataCache.emit('resolved');
				return result;
			});
		const started = controller.start();
		await vi.advanceTimersByTimeAsync(50);
		await started;
		expect(controller.counts).toEqual({ nodes: 5, links: 2 });
		expect(layout).toHaveBeenCalledTimes(2);
		await vi.runAllTimersAsync();
		expect(controller.counts).toEqual({ nodes: 4, links: 1 });
		expect(layout).toHaveBeenCalledTimes(3);
	});

	it('recovers if an edit is reverted after the first layout was cancelled', async () => {
		const { controller, internals, metadataCache, resolveLinks } = fixture();
		const pending = holdLayout(internals.index);
		const started = controller.start();
		await vi.advanceTimersByTimeAsync(10);
		const original = internals.index.model;
		vi.spyOn(internals.index.computation, 'cancelLayout').mockImplementationOnce(() => {
			pending.finish(true);
			metadataCache.resolvedLinks['A/one.md'] = {};
			metadataCache.unresolvedLinks = {};
			metadataCache.emit('resolved');
		});
		resolveLinks();
		await vi.runAllTimersAsync(); await started;
		expect(internals.index.model).toBe(original);
		expect(pending.layout).toHaveBeenCalledTimes(2);
		expect(controller.counts).toEqual({ nodes: 4, links: 0 });
	});

	it('does not initialize graphics after closing during startup', async () => {
		const { controller, internals } = fixture();
		const started = controller.start();
		const prepare = vi.spyOn(internals.renderer, 'prepare');
		const upload = vi.spyOn(internals.renderer, 'setData');
		controller.dispose();
		await vi.runAllTimersAsync();
		await started;
		expect(prepare).not.toHaveBeenCalled();
		expect(upload).not.toHaveBeenCalled();
	});

	it('skips a hidden pane size and batches the resize and fit when visible again', async () => {
		const { controller, internals, host } = fixture();
		const started = controller.start();
		const resize = vi.spyOn(internals.renderer, 'resize');
		const fit = vi.spyOn(internals.renderer, 'fitToLayout');
		const flush = vi.spyOn(internals.renderer, 'endRenderBatch');
		host.clientWidth = 0;
		await vi.runAllTimersAsync(); await started;
		expect(resize).not.toHaveBeenCalled();
		expect(fit).not.toHaveBeenCalled();
		flush.mockClear();
		host.clientWidth = 920;
		controller.resize();
		expect(resize).toHaveBeenCalledWith(920, 800);
		expect(resize).toHaveBeenCalledBefore(fit);
		expect(fit).toHaveBeenCalledBefore(flush);
		expect(flush).toHaveBeenCalledOnce();
	});

	it('does not repeat a layout for metadata already consumed before computation', async () => {
		const { controller, internals, resolveLinks } = fixture();
		const layout = vi.spyOn(internals.index.computation, 'layout');
		const started = controller.start();
		resolveLinks();
		await vi.runAllTimersAsync(); await started;
		expect(controller.counts).toEqual({ nodes: 5, links: 2 });
		expect(layout).toHaveBeenCalledOnce();
	});
});
