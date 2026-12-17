export interface BandConstraint {
	a: number;
	b: number;
	/** angle[b] - angle[a] must be at least this value. */
	base: number;
	/** Additional space requested for a readable fork. */
	extra: number;
	/** Preserve the opening of small forks before trimming longer fans. */
	priority?: number;
}

interface Arc extends BandConstraint { weight: number }
type Adjacency = { to: number; index: number }[][];
interface ConstraintGraph { arcs: Arc[]; forward: Adjacency; backward: Adjacency }
interface Obstruction { blocking: number[]; overflow: number }
type Solution = { distance: Float64Array } | Obstruction | null;
export interface BandCentering { parent: number; first: number; last: number }

/** Solve ordered bands and outward corridors together. When a cycle cannot
 * accommodate every requested fork, reduce only the extra gaps on that cycle.
 * Physical clearance and the order constraints never become negotiable.
 */
export function solveBandConstraints(count: number, constraints: BandConstraint[], span: number, families: BandCentering[] = [], preferred?: Float64Array): number[] | null {
	const arcs: Arc[] = constraints.map((constraint) => ({ ...constraint, weight: constraint.base + constraint.extra }));
	// Topology is the same during relaxation, projection and centering.
	const forward: Adjacency = Array.from({ length: count }, () => []);
	const backward: Adjacency = Array.from({ length: count }, () => []);
	arcs.forEach(({ a, b }, index) => {
		forward[a]!.push({ to: b, index });
		backward[b]!.push({ to: a, index });
	});
	const graph = { arcs, forward, backward };
	for (let iteration = 0; iteration < 128; iteration++) {
		const earliest = solveDifferences(graph, span, false);
		if (!earliest) return null;
		if ('distance' in earliest) {
			const latest = solveDifferences(graph, span, true);
			if (!latest || !('distance' in latest)) return null;
			// The mean of two feasible solutions remains feasible and avoids
			// parking every family against the same side of its available space.
			let angles = [...earliest.distance].map((angle, i) => (angle + span - latest.distance[i]!) / 2);
			// A midpoint alone stacks loose rows near the same angle. Project
			// per-row targets into the feasible interval, then propagate both
			// directions so a family can borrow unused arc from its neighbors.
			if (preferred) {
				const seed = angles.map((_, i) => Math.min(span - latest.distance[i]!, Math.max(earliest.distance[i]!, preferred[i]!)));
				angles = projectAngles(graph, seed) ?? angles;
			}
			return centerBands(angles, graph, span, families);
		}
		const extra = earliest.blocking.reduce((sum, index) => sum + arcs[index]!.extra, 0);
		if (extra < earliest.overflow - 1e-8) return null;
		let remaining = Math.min(extra, Math.max(earliest.overflow * 1.02, extra * 0.2));
		while (remaining > 1e-12) {
			const weighted = earliest.blocking.reduce((sum, index) => sum + arcs[index]!.extra / (arcs[index]!.priority ?? 1), 0);
			if (weighted < 1e-12) break;
			let removed = 0;
			for (const index of earliest.blocking) {
				const arc = arcs[index]!;
				const amount = Math.min(arc.extra, remaining * arc.extra / (arc.priority ?? 1) / weighted);
				arc.extra -= amount;
				arc.weight = arc.base + arc.extra;
				removed += amount;
			}
			remaining -= removed;
		}
	}
	return null;
}

/** Both closures propagate moves to all affected neighbors and satisfy
 * the same spacing bounds, so their mean does too. */
function projectAngles(graph: ConstraintGraph, desired: number[]): number[] | null {
	const low = solveDifferences(graph, Infinity, false, desired);
	const high = solveDifferences(graph, Infinity, true, desired.map((angle) => -angle));
	if (!low || !high || !('distance' in low) || !('distance' in high)) return null;
	return Array.from(low.distance, (angle, i) => (angle - high.distance[i]!) / 2);
}

/** Project parent/fan centering onto the same feasible angular corridors.
 * Neighboring families can yield together before their radial lanes are chosen.
 * Keep the original solution if the bounded relaxation cannot settle safely.
 */
function centerBands(original: number[], graph: ConstraintGraph, span: number, families: BandCentering[]): number[] {
	if (!families.length) return original;
	const error = (values: number[]) => families.reduce((sum, family) => sum + (values[family.parent]! - (values[family.first]! + values[family.last]!) / 2) ** 2, 0);
	let best = original, bestError = error(original);
	for (let pass = 0; pass < 16; pass++) {
		const desired = best.slice();
		for (const { parent, first, last } of families) {
			desired[parent] = (desired[first]! + desired[last]!) / 2;
		}
		const angles = projectAngles(graph, desired);
		if (!angles) break;
		const minimum = Math.min(...angles), maximum = Math.max(...angles);
		if (maximum - minimum > span + 1e-8) break;
		const shift = (span - maximum - minimum) / 2;
		for (let i = 0; i < angles.length; i++) angles[i] = angles[i]! + shift;
		const score = error(angles);
		if (score >= bestError - 1e-12) break;
		best = angles; bestError = score;
	}
	return best;
}

function solveDifferences(graph: ConstraintGraph, span: number, reverse: boolean, seed?: number[]): Solution {
	const { arcs } = graph;
	const adjacent = reverse ? graph.backward : graph.forward;
	const count = adjacent.length;
	const distance = seed ? Float64Array.from(seed) : new Float64Array(count);
	const predecessor = new Int32Array(count).fill(-1);
	const previous = new Int32Array(count).fill(-1);
	// Indices follow the depth-first hierarchy order, so each ordered row is
	// a subsequence. Alternating sweeps propagate a change along the whole
	// row in one pass, even when an arc leads back to an earlier sibling.
	const dirty = new Uint8Array(count).fill(1);
	let pending = count, changes = 0;
	for (let pass = 0; pending > 0; pass++) {
		if (pass >= 4096) return null;
		const descending = (pass % 2 === 0) === reverse;
		for (let i = 0; i < count; i++) {
			const a = descending ? count - i - 1 : i;
			if (!dirty[a]) continue;
			dirty[a] = 0;
			pending--;
			for (const edge of adjacent[a]!) {
				const next = distance[a]! + arcs[edge.index]!.weight;
				if (next <= distance[edge.to]! + 1e-10) continue;
				distance[edge.to] = next;
				previous[edge.to] = a;
				predecessor[edge.to] = edge.index;
				if (next > span + 1e-8) {
					const obstruction = traceObstruction(edge.to, predecessor, previous, arcs, next - span);
					if (obstruction) return obstruction;
				}
				// Inspect the predecessor graph in linear time. Checking every
				// individual path on every relaxation is quadratic on deep trees.
				if (++changes % (count * 2) === 0) {
					const obstruction = findPositiveCycle(predecessor, previous, arcs);
					if (obstruction) return obstruction;
				}
				if (!dirty[edge.to]) {
					dirty[edge.to] = 1;
					pending++;
				}
			}
		}
	}
	return { distance };
}

function traceObstruction(start: number, predecessor: Int32Array, previous: Int32Array, arcs: Arc[], overflow: number): Obstruction | null {
	const path: number[] = [];
	const visited = new Map<number, number>();
	let node = start;
	while (node >= 0 && predecessor[node]! >= 0) {
		const cycleStart = visited.get(node);
		if (cycleStart !== undefined) {
			const blocking = path.slice(cycleStart);
			const weight = blocking.reduce((sum, index) => sum + arcs[index]!.weight, 0);
			return weight > 1e-10 ? { blocking, overflow: weight } : null;
		}
		visited.set(node, path.length);
		path.push(predecessor[node]!);
		node = previous[node]!;
	}
	return { blocking: path, overflow };
}

function findPositiveCycle(predecessor: Int32Array, previous: Int32Array, arcs: Arc[]): Obstruction | null {
	const seen = new Int32Array(predecessor.length);
	for (let i = 0; i < predecessor.length; i++) {
		if (seen[i] || predecessor[i]! < 0) continue;
		let node = i;
		const chain: number[] = [];
		while (node >= 0 && predecessor[node]! >= 0 && !seen[node]) {
			seen[node] = i + 1;
			chain.push(node);
			node = previous[node]!;
		}
		if (node < 0 || seen[node] !== i + 1) continue;
		const blocking = chain.slice(chain.indexOf(node)).map((id) => predecessor[id]!);
		const overflow = blocking.reduce((sum, index) => sum + arcs[index]!.weight, 0);
		if (overflow > 1e-10) return { blocking, overflow };
	}
	return null;
}
