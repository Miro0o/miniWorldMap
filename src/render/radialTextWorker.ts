import { RadialTextPainter, type TextFrame } from './radialText';

const painter = new RadialTextPainter();
const surface = new OffscreenCanvas(1, 1);
// The result is read back once per frame. Rasterizing text here avoids a
// separate GPU blur pass for every line's shadow on accelerated canvases.
const ctx = surface.getContext('2d', { willReadFrequently: true });
self.onmessage = (event: MessageEvent<TextFrame>) => {
	if (!ctx) throw new Error('Offscreen 2D rendering unavailable');
	const frame = event.data;
	if (surface.width !== frame.width) surface.width = frame.width;
	if (surface.height !== frame.height) surface.height = frame.height;
	painter.paint(ctx, frame);
	const bitmap = surface.transferToImageBitmap();
	self.postMessage(bitmap, { transfer: [bitmap] });
};
