import assert from "node:assert/strict";
import test from "node:test";
import {StylusPriorityPalmRejection} from "../src/palm-rejection.ts";

void test("accepts touch input before a pen has been seen", () => {
	const rejection = new StylusPriorityPalmRejection();

	assert.equal(rejection.shouldAcceptPointerType("touch"), true);
	assert.equal(rejection.shouldAcceptPointerType("mouse"), true);
});

void test("rejects touch input after pen activity and reports first pen detection", () => {
	const rejection = new StylusPriorityPalmRejection();

	assert.equal(rejection.observePointerType("pen"), true);
	assert.equal(rejection.observePointerType("pen"), false);
	assert.equal(rejection.penSeen, true);
	assert.equal(rejection.shouldAcceptPointerType("touch"), false);
	assert.equal(rejection.shouldAcceptPointerType("pen"), true);
	assert.equal(rejection.shouldAcceptPointerType("mouse"), true);
});

void test("can reset pen detection for a new input session", () => {
	const rejection = new StylusPriorityPalmRejection();
	rejection.observePointerType("pen");
	rejection.reset();

	assert.equal(rejection.penSeen, false);
	assert.equal(rejection.shouldAcceptPointerType("touch"), true);
});
