export interface CanvasPointLike {
	x: number;
	y: number;
}

export interface CanvasBoundsLike {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

interface NativeCanvasRectLike {
	cx?: unknown;
	cy?: unknown;
	width?: unknown;
	height?: unknown;
}

export interface NativeCanvasCoordinateSource {
	x?: unknown;
	y?: unknown;
	scale?: unknown;
	canvasRect?: NativeCanvasRectLike | null;
	posFromEvt?: (event: {clientX: number; clientY: number}) => unknown;
	posFromClient?: (point: CanvasPointLike) => unknown;
	domFromPos?: (point: CanvasPointLike) => unknown;
}

export function getNativeCanvasPointFromEvent(
	canvas: NativeCanvasCoordinateSource | null | undefined,
	event: {clientX: number; clientY: number},
): CanvasPointLike | null {
	if (!canvas) {
		return null;
	}

	const methodPoint = callCoordinateMethod(() => canvas.posFromEvt?.(event));

	if (methodPoint) {
		return methodPoint;
	}

	const manualPoint = getNativeCanvasPointFromClientPoint(canvas, {x: event.clientX, y: event.clientY});

	if (manualPoint) {
		return manualPoint;
	}

	return callCoordinateMethod(() => canvas.posFromClient?.({x: event.clientX, y: event.clientY}));
}

export function getNativeClientPointFromCanvasPosition(
	canvas: NativeCanvasCoordinateSource | null | undefined,
	position: CanvasPointLike,
): CanvasPointLike | null {
	if (!canvas) {
		return null;
	}

	const domPoint = callCoordinateMethod(() => canvas.domFromPos?.(position));

	if (domPoint) {
		const center = getNativeCanvasClientCenter(canvas);

		if (center) {
			return {
				x: domPoint.x + center.x,
				y: domPoint.y + center.y,
			};
		}
	}

	const x = getPositiveOrNegativeFiniteNumber(canvas.x);
	const y = getPositiveOrNegativeFiniteNumber(canvas.y);
	const scale = getNativeCanvasScreenScale(canvas);
	const center = getNativeCanvasClientCenter(canvas);

	if (x === null || y === null || scale === null || !center) {
		return null;
	}

	return {
		x: center.x + (position.x - x) * scale,
		y: center.y + (position.y - y) * scale,
	};
}

export function getNativeCanvasScreenScale(canvas: NativeCanvasCoordinateSource | null | undefined): number | null {
	if (!canvas) {
		return null;
	}

	const scale = getPositiveOrNegativeFiniteNumber(canvas.scale);
	return scale !== null && scale > 0 ? scale : null;
}

export function getNativeCanvasViewportBounds(canvas: NativeCanvasCoordinateSource | null | undefined): CanvasBoundsLike | null {
	if (!canvas) {
		return null;
	}

	const x = getPositiveOrNegativeFiniteNumber(canvas.x);
	const y = getPositiveOrNegativeFiniteNumber(canvas.y);
	const scale = getNativeCanvasScreenScale(canvas);
	const width = getPositiveOrNegativeFiniteNumber(canvas.canvasRect?.width);
	const height = getPositiveOrNegativeFiniteNumber(canvas.canvasRect?.height);

	if (x === null || y === null || scale === null || width === null || height === null || width <= 0 || height <= 0) {
		return null;
	}

	const halfWidth = width / (2 * scale);
	const halfHeight = height / (2 * scale);
	return {
		minX: x - halfWidth,
		minY: y - halfHeight,
		maxX: x + halfWidth,
		maxY: y + halfHeight,
	};
}

function getNativeCanvasPointFromClientPoint(
	canvas: NativeCanvasCoordinateSource,
	clientPoint: CanvasPointLike,
): CanvasPointLike | null {
	const x = getPositiveOrNegativeFiniteNumber(canvas.x);
	const y = getPositiveOrNegativeFiniteNumber(canvas.y);
	const scale = getNativeCanvasScreenScale(canvas);
	const center = getNativeCanvasClientCenter(canvas);

	if (x === null || y === null || scale === null || !center) {
		return null;
	}

	return {
		x: x + (clientPoint.x - center.x) / scale,
		y: y + (clientPoint.y - center.y) / scale,
	};
}

function getNativeCanvasClientCenter(canvas: NativeCanvasCoordinateSource): CanvasPointLike | null {
	const x = getPositiveOrNegativeFiniteNumber(canvas.canvasRect?.cx);
	const y = getPositiveOrNegativeFiniteNumber(canvas.canvasRect?.cy);
	return x === null || y === null ? null : {x, y};
}

function callCoordinateMethod(
	call: () => unknown,
): CanvasPointLike | null {
	try {
		return parseCanvasPoint(call());
	} catch {
		return null;
	}
}

function parseCanvasPoint(value: unknown): CanvasPointLike | null {
	if (typeof value !== "object" || value === null) {
		return null;
	}

	const point = value as {x?: unknown; y?: unknown};
	const x = getPositiveOrNegativeFiniteNumber(point.x);
	const y = getPositiveOrNegativeFiniteNumber(point.y);
	return x === null || y === null ? null : {x, y};
}

function getPositiveOrNegativeFiniteNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}
