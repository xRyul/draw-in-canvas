import assert from "node:assert/strict";
import test from "node:test";
import {isPenEraserPointerEvent} from "../src/stylus-input.ts";

function eventLike(pointerType: string, button: number, buttons: number) {
	return {pointerType, button, buttons};
}

void test("detects the eraser end from the eraser buttons bitmask", () => {
	assert.equal(isPenEraserPointerEvent(eventLike("pen", 5, 32)), true);
	assert.equal(isPenEraserPointerEvent(eventLike("pen", -1, 32)), true);
});

void test("detects the eraser end from button 5 even without the bitmask", () => {
	assert.equal(isPenEraserPointerEvent(eventLike("pen", 5, 0)), true);
});

void test("does not treat pen tip contact as eraser", () => {
	assert.equal(isPenEraserPointerEvent(eventLike("pen", 0, 1)), false);
});

void test("does not treat mouse input as eraser", () => {
	assert.equal(isPenEraserPointerEvent(eventLike("mouse", 5, 32)), false);
});




