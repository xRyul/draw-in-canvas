import type {App, TFile} from "obsidian";
import {normalizeStrokeHardness, normalizeStrokeOpacity} from "./settings-model.ts";
import {
	isStrokeHandwriting,
	normalizeStrokeHandwriting,
	type StrokeHandwritingSettingsSource,
} from "./stroke-handwriting.ts";
import {
	type CanvasDrawingData,
	type CanvasStroke,
	COLOR_HISTORY_LIMIT,
	DRAWING_DATA_KEY,
	DRAWING_DATA_VERSION,
	type JsonCanvasDocument,
	type StrokePoint,
	normalizeStrokePressure,
	createEmptyDrawingData,
	createStrokeId,
} from "./types.ts";

export interface LoadedCanvasDrawingData {
	data: CanvasDrawingData;
	didBackfillStrokeHandwriting: boolean;
}

interface CanvasStrokeNormalizationResult {
	stroke: CanvasStroke;
	didBackfillStrokeHandwriting: boolean;
}

export async function loadCanvasDrawingData(
	app: App,
	file: TFile,
	handwritingFallbackSettings?: StrokeHandwritingSettingsSource,
): Promise<CanvasDrawingData> {
	return (await loadCanvasDrawingDataWithMetadata(app, file, handwritingFallbackSettings)).data;
}

export async function loadCanvasDrawingDataWithMetadata(
	app: App,
	file: TFile,
	handwritingFallbackSettings?: StrokeHandwritingSettingsSource,
): Promise<LoadedCanvasDrawingData> {
	const canvasDocument = await readJsonCanvasDocument(app, file);
	return normalizeDrawingData(canvasDocument[DRAWING_DATA_KEY], handwritingFallbackSettings);
}

// Strokes are normalized when loaded and when created from pointer input, so saving
// must not re-normalize: doing so rebuilds every stroke and point object on each save,
// which is the dominant main-thread cost on dense canvases.
//
// The optional document cache lets callers reuse the non-drawing parts of the canvas
// document (nodes, edges) across saves instead of re-reading and re-parsing the whole
// file every time. Callers must invalidate the cache when the file changes externally.
export interface CanvasDocumentCache {
	canvasDocument: JsonCanvasDocument | null;
}

export async function saveCanvasDrawingData(
	app: App,
	file: TFile,
	drawingData: CanvasDrawingData,
	documentCache?: CanvasDocumentCache,
): Promise<void> {
	const canvasDocument = documentCache?.canvasDocument ?? await readJsonCanvasDocument(app, file);
	canvasDocument[DRAWING_DATA_KEY] = drawingData;
	await writeJsonCanvasDocument(app, file, canvasDocument);

	if (documentCache) {
		documentCache.canvasDocument = canvasDocument;
	}
}

export async function clearCanvasDrawingData(app: App, file: TFile): Promise<void> {
	const canvasDocument = await readJsonCanvasDocument(app, file);
	delete canvasDocument[DRAWING_DATA_KEY];
	await writeJsonCanvasDocument(app, file, canvasDocument);
}

function normalizeDrawingData(
	value: unknown,
	handwritingFallbackSettings?: StrokeHandwritingSettingsSource,
): LoadedCanvasDrawingData {
	if (!isRecord(value)) {
		return {
			data: createEmptyDrawingData(),
			didBackfillStrokeHandwriting: false,
		};
	}

	const rawStrokes = Array.isArray(value.strokes) ? value.strokes : [];
	const strokeResults = rawStrokes
		.map((rawStroke) => toCanvasStroke(rawStroke, handwritingFallbackSettings))
		.filter(isPresent);
	const strokes = strokeResults.map((result) => result.stroke);
	const colorHistory = toColorHistory(value.colorHistory);

	return {
		data: {
			version: DRAWING_DATA_VERSION,
			strokes,
			colorHistory,
		},
		didBackfillStrokeHandwriting: strokeResults.some((result) => result.didBackfillStrokeHandwriting),
	};
}

function toColorHistory(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}

	const colorHistory: string[] = [];

	for (const rawColor of value) {
		if (typeof rawColor !== "string") {
			continue;
		}

		const color = normalizeColorHistoryColor(rawColor);

		if (!color || colorHistory.includes(color)) {
			continue;
		}

		colorHistory.push(color);

		if (colorHistory.length >= COLOR_HISTORY_LIMIT) {
			break;
		}
	}

	return colorHistory;
}

function normalizeColorHistoryColor(value: string): string | null {
	const match = /^#?([\da-f]{6})$/i.exec(value.trim());
	const hexValue = match?.[1];

	if (!hexValue) {
		return null;
	}

	return `#${hexValue.toLowerCase()}`;
}

function toCanvasStroke(
	value: unknown,
	handwritingFallbackSettings?: StrokeHandwritingSettingsSource,
): CanvasStrokeNormalizationResult | null {
	if (!isRecord(value)) {
		return null;
	}

	const rawPoints = Array.isArray(value.points) ? value.points : [];
	const points = rawPoints.map(toStrokePoint).filter(isPresent);

	if (points.length === 0) {
		return null;
	}

	return {
		stroke: {
			id: typeof value.id === "string" && value.id.length > 0 ? value.id : createStrokeId(),
			color: typeof value.color === "string" && value.color.length > 0 ? value.color : "#ff5a5f",
			width: toPositiveNumber(value.width, 4),
			hardness: normalizeStrokeHardness(value.hardness),
			opacity: normalizeStrokeOpacity(value.opacity),
			handwriting: normalizeStrokeHandwriting(value.handwriting, handwritingFallbackSettings),
			points,
			createdAt: toPositiveNumber(value.createdAt, Date.now()),
		},
		didBackfillStrokeHandwriting: !isStrokeHandwriting(value.handwriting),
	};
}

function toStrokePoint(value: unknown): StrokePoint | null {
	if (!isRecord(value)) {
		return null;
	}

	if (typeof value.x !== "number" || typeof value.y !== "number") {
		return null;
	}

	if (!Number.isFinite(value.x) || !Number.isFinite(value.y)) {
		return null;
	}

	const pressure = normalizeStrokePressure(value.pressure);
	const point: StrokePoint = {
		x: value.x,
		y: value.y,
	};

	if (pressure !== undefined) {
		point.pressure = pressure;
	}

	return point;
}

function toPositiveNumber(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

async function readJsonCanvasDocument(app: App, file: TFile): Promise<JsonCanvasDocument> {
	const rawFile = await app.vault.read(file);
	const parsedFile: unknown = JSON.parse(rawFile || "{}");

	if (!isRecord(parsedFile)) {
		throw new Error("Canvas file did not contain a JSON object.");
	}

	return parsedFile;
}

async function writeJsonCanvasDocument(app: App, file: TFile, canvasDocument: JsonCanvasDocument): Promise<void> {
	await app.vault.modify(file, `${JSON.stringify(canvasDocument, null, "\t")}\n`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPresent<T>(value: T | null): value is T {
	return value !== null;
}
