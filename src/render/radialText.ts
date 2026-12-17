/// <reference lib="es2022.intl" />
import type { LabelView } from './radialLabelPlacement';

export const PAN_MARGIN = 96;
export interface TextItem {
	title: string;
	x: number;
	y: number;
	fontSize: number;
	maxWidth: number;
	strong: boolean;
	opacity: number;
}

export interface TextStyle {
	family: string;
	color: string;
	shadow: string;
	padding: number;
	weight: string;
}
export interface TextFrame {
	items: TextItem[];
	view: LabelView;
	style: TextStyle;
	ratio: number;
	width: number;
	height: number;
}

interface TextRun {
	font: string;
	width: number;
	lines: string[];
}
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

/** Collapse whitespace like CSS, wrap words first and split oversized words
 * only at grapheme boundaries (including joined emoji and combining marks). */
export function wrapRadialText(title: string, width: number, measure: (s: string) => number): string[] {
	const text = title.trim().replace(/[\t\n\r ]+/g, ' ');
	if (measure(text) <= width) return [text];
	const lines: string[] = [];
	let line = '';
	for (const word of text.split(' ')) {
		const next = line ? line + ' ' + word : word;
		if (measure(next) <= width) {
			line = next;
			continue;
		}
		if (line) lines.push(line);
		line = word;
		if (measure(word) <= width) continue;
		line = '';
		const parts = segmenter ? Array.from(segmenter.segment(word), (s) => s.segment) : Array.from(word);
		for (const part of parts) {
			if (line && measure(line + part) > width) {
				lines.push(line);
				line = '';
			}
			line += part;
		}
	}
	if (line) lines.push(line);
	return lines;
}

/** A scene owns a fixed set of titles. Keep at most one wrapping per title
 * regardless of how many distinct zoom factors are visited. */
export class RadialTextPainter {
	private runs = new Map<string, TextRun>();

	paint(ctx: Context, frame: TextFrame): void {
		const { width, height, ratio, style, items } = frame;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, width, height);
		ctx.setTransform(ratio, 0, 0, ratio, PAN_MARGIN * ratio, PAN_MARGIN * ratio);
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		ctx.fillStyle = style.color;
		ctx.shadowColor = style.shadow;
		ctx.shadowOffsetY = ratio;
		ctx.shadowBlur = 4 * ratio;
		const measure = (s: string) => ctx.measureText(s).width;
		let previousFont = '';
		for (const { title, x, y, fontSize, maxWidth, strong, opacity } of items) {
			const font = (strong ? '600' : style.weight) + ' ' + fontSize.toFixed(2) + 'px ' + style.family;
			if (previousFont !== font) ctx.font = previousFont = font;
			const width = maxWidth - style.padding;
			let run = this.runs.get(title);
			if (!run || run.font !== font || run.width !== width) {
				run = { font, width, lines: wrapRadialText(title, width, measure) };
				this.runs.set(title, run);
			}
			ctx.globalAlpha = opacity;
			const lineHeight = 1.17 * fontSize;
			for (let j = 0; j < run.lines.length; j++) {
				ctx.fillText(run.lines[j]!, x, y + (j + 0.5) * lineHeight);
			}
		}
	}
}
