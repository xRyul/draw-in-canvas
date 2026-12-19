import assert from "node:assert/strict";
import test from "node:test";
import {
	getNativeCanvasPointFromEvent,
	getNativeCanvasScreenScale,
	getNativeCanvasViewportBounds,
	getNativeClientPointFromCanvasPosition,
} from "../src/canvas-coordinates.ts";

void test("uses the native canvas event conversion when available", () => {
	const canvas = {
		posFromEvt(event: {clientX: number; clientY: number}) {
			return {x: event.clientX + 10, y: event.clientY - 20};
		},
	};

	assert.deepEqual(getNativeCanvasPointFromEvent(canvas, {clientX: 5, clientY: 30}), {x: 15, y: 10});
});

void test("falls back to the native viewport center, scale, and rect math", () => {
	const canvas = {
		x: 100,
		y: 200,
		scale: 2,
		canvasRect: {cx: 400, cy: 300, width: 800, height: 600},
	};

	assert.deepEqual(getNativeCanvasPointFromEvent(canvas, {clientX: 450, clientY: 330}), {x: 125, y: 215});
	assert.deepEqual(getNativeClientPointFromCanvasPosition(canvas, {x: 125, y: 215}), {x: 450, y: 330});
	assert.equal(getNativeCanvasScreenScale(canvas), 2);
	assert.deepEqual(getNativeCanvasViewportBounds(canvas), {
		minX: -100,
		minY: 50,
		maxX: 300,
		maxY: 350,
	});
});

void test("ignores invalid native conversion results", () => {
	const canvas = {
		posFromEvt() {
			return {x: Number.NaN, y: 20};
		},
		x: 10,
		y: 20,
		scale: 1,
		canvasRect: {cx: 100, cy: 100, width: 200, height: 200},
	};

	assert.deepEqual(getNativeCanvasPointFromEvent(canvas, {clientX: 110, clientY: 90}), {x: 20, y: 10});
});

void test("returns null when no reliable native conversion exists", () => {
	assert.equal(getNativeCanvasPointFromEvent({}, {clientX: 1, clientY: 2}), null);
	assert.equal(getNativeCanvasScreenScale({scale: 0}), null);
	assert.equal(getNativeCanvasViewportBounds({x: 0, y: 0, scale: 1, canvasRect: {width: 0, height: 10}}), null);
});
