import assert from "node:assert/strict";
import test from "node:test";

interface WrittenCanvasDocument {
	nodes?: unknown[];
	drawInCanvas?: {
		version?: number;
		strokes?: Array<{points?: Array<Record<string, unknown>>}>;
	};
}

function parseWritten(content: string): WrittenCanvasDocument {
	return JSON.parse(content) as WrittenCanvasDocument;
}
import {saveCanvasDrawingData, type CanvasDocumentCache} from "../src/canvas-file.ts";
import {DRAWING_DATA_VERSION, createEmptyDrawingData} from "../src/types.ts";
import type {App, TFile} from "obsidian";

function createStroke(id: string, points: Array<{x: number; y: number; pressure?: number}>) {
	return {
		id,
		color: "#ff5a5f",
		width: 4,
		hardness: 1,
		opacity: "1",
		handwriting: "linear",
		points,
		createdAt: 1700000000000,
	};
}

function createHarness(initialDocument: Record<string, unknown>) {
	const fileContent = {current: `${JSON.stringify(initialDocument, null, "\t")}\n`};
	// eslint-disable-next-line obsidianmd/no-tfile-tfolder-cast
	const file = {path: "test.canvas"} as TFile;
	const counts = {read: 0, modify: 0};
	const app = {
		vault: {
			read: async () => {
				counts.read++;
				return fileContent.current;
			},
			modify: async (_file: TFile, content: string) => {
				counts.modify++;
				fileContent.current = content;
			},
		},
	} as unknown as App;

	return {app, file, fileContent, counts};
}

const baseDocument = {
	nodes: [{id: "node1", type: "text", text: "hello", x: 0, y: 0, width: 100, height: 100}],
	edges: [],
};

void test("writes drawing data while preserving canvas nodes", async () => {
	const {app, file, fileContent} = createHarness(baseDocument);
	const drawingData = {
		...createEmptyDrawingData(),
		strokes: [createStroke("s1", [{x: 1, y: 2}, {x: 3, y: 4}])],
	};

	await saveCanvasDrawingData(app, file, drawingData as never);

	const written = parseWritten(fileContent.current);
	assert.deepEqual(written.nodes, baseDocument.nodes);
	assert.equal(written.drawInCanvas?.strokes?.length, 1);
	assert.equal(written.drawInCanvas?.version, DRAWING_DATA_VERSION);
});

void test("saves stroke points verbatim without re-normalizing", async () => {
	const {app, file, fileContent} = createHarness(baseDocument);
	const point = {x: 1, y: 2, pressure: 0.5};
	const drawingData = {
		...createEmptyDrawingData(),
		strokes: [createStroke("s1", [point, {x: 3, y: 4}])],
	};

	await saveCanvasDrawingData(app, file, drawingData as never);

	const written = parseWritten(fileContent.current);
	assert.deepEqual(written.drawInCanvas?.strokes?.[0]?.points?.[0], point);
});

void test("reuses the cached document instead of re-reading the file", async () => {
	const {app, file, counts} = createHarness(baseDocument);
	const cache: CanvasDocumentCache = {canvasDocument: null};
	const drawingData = createEmptyDrawingData();

	await saveCanvasDrawingData(app, file, drawingData, cache);
	assert.equal(counts.read, 1);
	assert.notEqual(cache.canvasDocument, null);

	await saveCanvasDrawingData(app, file, drawingData, cache);
	assert.equal(counts.read, 1);
	assert.equal(counts.modify, 2);
});

void test("re-reads after cache invalidation and picks up external node changes", async () => {
	const {app, file, fileContent, counts} = createHarness(baseDocument);
	const cache: CanvasDocumentCache = {canvasDocument: null};
	const drawingData = createEmptyDrawingData();

	await saveCanvasDrawingData(app, file, drawingData, cache);

	const externallyEdited = {
		...baseDocument,
		nodes: [...baseDocument.nodes, {id: "node2", type: "text", text: "new", x: 5, y: 5, width: 50, height: 50}],
	};
	fileContent.current = `${JSON.stringify(externallyEdited, null, "\t")}\n`;
	cache.canvasDocument = null;

	await saveCanvasDrawingData(app, file, drawingData, cache);

	const written = parseWritten(fileContent.current);
	assert.equal(written.nodes?.length, 2);
	assert.equal(counts.read, 2);
});
