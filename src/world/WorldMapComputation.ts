import workerSource from 'worker:./worldWorker.ts';
import type { RadialLayout, RadialLayoutOptions } from '../layout/radial/layoutRadial';
import { compute, type ComputationProgress, type ComputationResponse, type ComputationResult, type ComputationTask, type WorldSnapshot } from './computation';
import type { VisibleWorldGraph, WorldModel } from './types';
import { RadialLayoutCache } from './RadialLayoutCache';

type Progress = (stage: ComputationProgress['stage']) => void;

interface PendingTask {
	type: ComputationTask['type'];
	progress?: Progress;
	resolve(result: ComputationResult | null): void;
	reject(error: Error): void;
	timer: number;
}

/** One worker per view. A submitted layout must never be restarted on the UI
 * thread after a timeout or an error. Leave the previous scene usable. */
export class WorldMapComputation {
	private worker: Worker | null = null;
	private workerUnavailable = false;
	private disposed = false;
	private nextId = 0;
	private pending = new Map<number, PendingTask>();
	private pendingLayout: {
		graph: VisibleWorldGraph;
		options: RadialLayoutOptions;
		promise: Promise<RadialLayout | null>;
		subscription: { progress?: Progress };
	} | null = null;

	constructor(private layoutCache = new RadialLayoutCache()) {}

	buildModel(snapshot: WorldSnapshot): Promise<WorldModel | null> {
		return this.run({ type: 'model', snapshot }) as Promise<WorldModel | null>;
	}

	layout(graph: VisibleWorldGraph, options: RadialLayoutOptions, progress?: Progress): Promise<RadialLayout | null> {
		if (this.disposed) return Promise.resolve(null);
		const current = this.pendingLayout;
		if (current?.graph === graph && current.options.ringSpacing === options.ringSpacing
			&& current.options.nodeSpacing === options.nodeSpacing && current.options.swirlStrength === options.swirlStrength) {
			current.subscription.progress = progress;
			return current.promise;
		}
		const snapshot = { ...options };
		// Hover-only links never enter radial placement or route generation.
		// Do not serialize or transfer that potentially unbounded overlay.
		const input = graph.hoverLinkEdges.length ? { ...graph, hoverLinkEdges: [] } : graph;
		const key = this.layoutCache.key(input, snapshot);
		const cached = this.layoutCache.get(key);
		if (cached) return Promise.resolve().then(() => this.disposed ? null : cached);
		const subscription = { progress };
		const report: Progress = (stage) => subscription.progress?.(stage);
		const result = this.run({ type: 'layout', graph: input, options: snapshot }, report) as Promise<RadialLayout | null>;
		const promise = result.then((layout) => {
			if (layout && !this.disposed) this.layoutCache.set(key, layout);
			return layout;
		}).finally(() => {
			if (this.pendingLayout?.subscription === subscription) this.pendingLayout = null;
		});
		this.pendingLayout = { graph, options: snapshot, promise, subscription };
		return promise;
	}

	/** The layout solver runs synchronously inside the worker. A superseding
	 * navigation can release it instead of waiting behind an obsolete map. */
	cancelLayout(): void {
		if (!this.pendingLayout || [...this.pending.values()].some((task) => task.type !== 'layout')) return;
		this.pendingLayout = null;
		this.stopWorker();
	}

	private watchdog(type: ComputationTask['type']): number {
		return window.setTimeout(() => this.stopWorker(new Error('World map worker timed out')), type === 'layout' ? 120_000 : 30_000);
	}

	private async run(task: ComputationTask, progress?: Progress): Promise<ComputationResult | null> {
		if (this.disposed) return null;
		try {
			const worker = this.getWorker();
			if (worker) {
				return await new Promise<ComputationResult | null>((resolve, reject) => {
					const id = ++this.nextId;
					const timer = this.watchdog(task.type);
					this.pending.set(id, { type: task.type, resolve, reject, timer, progress });
					try {
						worker.postMessage({ ...task, id, reportProgress: Boolean(progress) });
					} catch (error) {
						this.stopWorker(error instanceof Error ? error : new Error(String(error)));
					}
				});
			}
		} catch (error) {
			if (task.type === 'layout') throw error;
		}
		return this.disposed ? null : compute(task, progress);
	}

	private getWorker(): Worker | null {
		if (this.worker || this.workerUnavailable || this.disposed) return this.worker;
		if (typeof Worker === 'undefined') {
			this.workerUnavailable = true;
			return null;
		}
		let url = '';
		try {
			url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
			const worker = new Worker(url);
			worker.onmessage = (event: MessageEvent<ComputationResponse | ComputationProgress>) => {
				const response = event.data;
				const task = this.pending.get(response.id);
				if (!task) return;
				window.clearTimeout(task.timer);
				if ('stage' in response) {
					task.timer = this.watchdog(task.type);
					task.progress?.(response.stage);
					return;
				}
				this.pending.delete(response.id);
				if ('error' in response) task.reject(new Error(response.error));
				else task.resolve(response.result);
			};
			worker.onerror = (event) => {
				event.preventDefault();
				if (worker === this.worker) this.stopWorker(new Error(event.message));
			};
			worker.onmessageerror = () => {
				if (worker === this.worker) this.stopWorker(new Error('World map worker message failed'));
			};
			this.worker = worker;
		} catch {
			this.workerUnavailable = true;
		} finally {
			if (url) URL.revokeObjectURL(url);
		}
		return this.worker;
	}

	private stopWorker(error?: Error): void {
		this.worker?.terminate();
		this.worker = null;
		for (const task of this.pending.values()) {
			window.clearTimeout(task.timer);
			if (error) task.reject(error);
			else task.resolve(null);
		}
		this.pending.clear();
	}

	dispose(): void {
		this.disposed = true;
		this.pendingLayout = null;
		this.stopWorker();
	}
}
