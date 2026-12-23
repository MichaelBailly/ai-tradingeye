import type { ChartController } from '#lib/chart/controller.ts';
import { priceToY, yToPrice } from '#lib/chart/priceScale.ts';
import { indexToX, xToIndex } from '#lib/chart/timeScale.ts';
import { ViewportModel } from '#lib/chart/viewportModel.ts';

export function slotX(controller: ChartController, index: number) {
	const state = controller.getRenderState();
	return indexToX(index, state.viewport, state.layout.plotWidth);
}
export function slotAtX(controller: ChartController, x: number) {
	const state = controller.getRenderState();
	return xToIndex(x, state.viewport, state.layout.plotWidth);
}
export function scaleY(controller: ChartController, price: number) {
	const state = controller.getRenderState();
	return priceToY(
		price,
		state.priceScale.min,
		state.priceScale.max,
		state.layout.plotHeight,
		state.priceScale.mode
	);
}
export function priceAtY(controller: ChartController, y: number) {
	const state = controller.getRenderState();
	return yToPrice(
		y,
		state.priceScale.min,
		state.priceScale.max,
		state.layout.plotHeight,
		state.priceScale.mode
	);
}

export function createViewportModel(onDirty: () => void = () => {}): ViewportModel {
	const model = new ViewportModel(onDirty, () => model.candles);
	return model;
}

export function getModelRenderState(model: ViewportModel) {
	return model.getRenderState({
		bollinger: null,
		rsi: null,
		drawings: [],
		draftDrawing: null,
		selectedDrawingId: null,
		activeTool: 'pointer'
	});
}
