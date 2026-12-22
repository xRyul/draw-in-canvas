import {App, EventRef, Notice, setIcon} from "obsidian";
import {loadCanvasDrawingDataWithMetadata, saveCanvasDrawingData, type CanvasDocumentCache} from "./canvas-file";
import {CanvasTarget} from "./canvas-target";
import {getTinyCanvasEdgeVisualScale} from "./canvas-edge-scale";
import {NativeCanvasInteractionLimits} from "./canvas-limits";
import {NativeCanvasElementScaleControls} from "./canvas-element-scale-controls";
import {
	CANVAS_DOM_MUTATION_SYNC_ALL,
	getCanvasDomMutationSyncFlags,
	mergeCanvasDomMutationSyncFlags,
	type CanvasDomMutationSyncFlags,
} from "./canvas-dom-mutations";
import {
	DrawInCanvasSettings,
	FREEHAND_SLIDER_SETTINGS,
	FreehandSliderSetting,
	STROKE_HARDNESS_MAX,
	STROKE_HARDNESS_MIN,
	STROKE_HARDNESS_STEP,
	STROKE_OPACITY_MAX,
	STROKE_OPACITY_MIN,
	STROKE_OPACITY_STEP,
	STROKE_WIDTH_MAX,
	STROKE_WIDTH_MIN,
	STROKE_WIDTH_STEP,
	normalizeFreehandSliderValue,
	normalizeStrokeHardness,
	normalizeStrokeOpacity,
	normalizeStrokeWidth,
} from "./settings";
import {
	createStrokeHandwriting,
	getStrokeHandwriting,
	shouldUseHandwrittenStrokePathForLength,
} from "./stroke-handwriting.ts";
import {
	areStrokeStylesEqual,
	cloneStrokeStyle,
	getStrokeStyle,
	setStrokeStyle,
	type CanvasStrokeStyle,
} from "./stroke-style.ts";
import {
	getStrokeColorButtonLabel,
	getStrokeControlsGroupLabel,
	getStrokeControlsMode,
	getStrokeOpacitySliderLabel,
	getStrokeSettingsButtonLabel,
	getStrokeSizeSliderLabel,
	shouldShowStrokeControls,
	type StrokeControlsMode,
} from "./stroke-controls-mode";
import {
	CanvasDrawingData,
	CanvasStroke,
	COLOR_HISTORY_LIMIT,
	StrokePoint,
	normalizeStrokePressure,
	createEmptyDrawingData,
	createStrokeId,
	pointsToSvgPath,
	roundCoordinate,
} from "./types";
import {getStroke} from "./perfect-freehand";
import {updateVisibleStrokePaintAttributes} from "./stroke-paint";
import {
	areIdOrdersEqual,
	hasLayerOrderChanged,
	orderItemsByIds,
	reorderIdsByLayerAction,
	type LayerAction,
} from "./layering";
import {
	getHandwrittenActiveStrokePreviewTailStartIndex,
	getNextHandwrittenActiveStrokePreviewChunk,
} from "./active-stroke-preview";
import {
	StrokeSpatialIndex,
	expandSpatialBounds,
	getPointSpatialQueryBounds,
	getStrokeSpatialIndexBounds,
	type StrokeSpatialIndexEntry,
} from "./stroke-spatial-index";
import {
	expandStrokeRenderViewportBounds,
	filterVisibleStrokeIds,
} from "./stroke-render-viewport";
import {shouldRenderStrokeAtLevelOfDetail} from "./stroke-render-lod";
import {getStrokeRenderBatchKeyForStyle, getStrokeRenderItems} from "./stroke-render-batching";
import {
	DENSE_STROKE_RASTER_RENDER_THRESHOLD,
	RASTER_RENDER_FRAME_BUDGET_MS,
	RASTER_RENDER_TIME_CHECK_INTERVAL,
	expandRasterRenderViewportBounds,
	getRasterDevicePixelRatio,
	getStrokeRasterRenderPlan,
	shouldUseChunkedRasterStrokeRenderer,
	shouldUseRasterStrokeRenderer
} from "./stroke-raster-render";
import {
	doRasterTileBoundsIntersectAny,
	getRasterTileEntries,
	getRasterTileEntriesRange,
	getRasterTileRange,
	getRasterTileWorldSize,
	MAX_RASTER_TILE_CACHE_TILES,
	RASTER_TILE_SETUP_FRAME_BUDGET_MS,
	RASTER_TILE_SETUP_TIME_CHECK_INTERVAL,
	shouldUseTiledRasterCache,
	TILED_RASTER_CACHE_STROKE_THRESHOLD,
	type RasterTileEntry,
	type RasterTileRange,
} from "./stroke-raster-tile-cache";
import {
	createStrokePathCacheKey,
	StrokePathCache,
} from "./stroke-path-cache";
import {
	getCanvasDistanceForScreenPixels,
	getCanvasStrokeHandwritingForScreenPixels,
	getCanvasStrokeWidthForScreenPixels,
} from "./stroke-width.ts";
import {
	getNativeCanvasPointFromEvent,
	getNativeCanvasScreenScale,
	getNativeCanvasViewportBounds,
	getNativeClientPointFromCanvasPosition,
	type NativeCanvasCoordinateSource,
} from "./canvas-coordinates.ts";
import {StylusPriorityPalmRejection} from "./palm-rejection.ts";
import {isPenEraserPointerEvent} from "./stylus-input.ts";

const SVG_NS = "http://www.w3.org/2000/svg";
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const MIN_POINT_DISTANCE = 1;
const DRAG_MOVE_THRESHOLD = 1;
const HIT_TARGET_PADDING = 10;
const MIN_HIT_TARGET_SIZE = 12;
const RESIZE_HANDLE_SIZE = 10;
const RESIZE_HANDLE_HIT_PADDING = 6;
const SELECTION_PADDING = 4;
const SELECTION_STROKE_WIDTH = 1.5;
const SELECTION_DASH_LENGTH = 6;
const SELECTION_DASH_GAP = 4;
const SELECTION_CORNER_RADIUS = 4;
const SELECTION_HANDLE_CORNER_RADIUS = 2;
const STROKE_SCALE_MENU_GAP = 10;
const STROKE_SCALE_MENU_MARGIN = 10;
const STROKE_SCALE_MENU_FALLBACK_WIDTH = 180;
const STROKE_SCALE_MENU_FALLBACK_HEIGHT = 42;
const STROKE_LAYER_ACTIONS = [
	"send-to-back",
	"send-backward",
	"bring-forward",
	"bring-to-front",
] as const satisfies readonly LayerAction[];
const STROKE_LAYER_BUTTON_CONFIGS: Record<LayerAction, {label: string; icon: string}> = {
	"send-to-back": {label: "Send selected drawing to back", icon: "arrow-down-to-line"},
	"send-backward": {label: "Send selected drawing backward", icon: "arrow-down"},
	"bring-forward": {label: "Bring selected drawing forward", icon: "arrow-up"},
	"bring-to-front": {label: "Bring selected drawing to front", icon: "arrow-up-to-line"},
};
const MIN_RESIZE_SCALE = 0.05;
const TINY_ELEMENT_MIN_RESIZE_SCALE = 0.001;
const RESIZE_SCALE_EPSILON = 0.001;
const MIN_SCALED_STROKE_WIDTH = 0.001;
const SAVE_DEBOUNCE_MS = 800;
const MAX_UNDO_HISTORY_ACTIONS = 500;
const TOOLBAR_LONG_PRESS_MS = 450;
const CAPTURE_LAYER_Z_INDEX = 3;
const MIN_TOOLBAR_CONTROLS_Z_INDEX = CAPTURE_LAYER_Z_INDEX + 1;
const ACTIVE_STROKE_PREVIEW_WINDOW_SIZE = 160;
const ACTIVE_STROKE_PREVIEW_CHUNK_SIZE = 96;
const PRESET_STROKE_COLORS = [
	{name: "Red", value: "#ef4444"},
	{name: "Orange", value: "#f97316"},
	{name: "Amber", value: "#f59e0b"},
	{name: "Yellow", value: "#eab308"},
	{name: "Lime", value: "#84cc16"},
	{name: "Green", value: "#22c55e"},
	{name: "Emerald", value: "#10b981"},
	{name: "Teal", value: "#14b8a6"},
	{name: "Cyan", value: "#06b6d4"},
	{name: "Blue", value: "#3b82f6"},
	{name: "Indigo", value: "#6366f1"},
	{name: "Violet", value: "#8b5cf6"},
	{name: "Purple", value: "#a855f7"},
	{name: "Fuchsia", value: "#d946ef"},
	{name: "Pink", value: "#ec4899"},
	{name: "Rose", value: "#f43f5e"},
	{name: "Coral", value: "#fb7185"},
	{name: "Brown", value: "#92400e"},
	{name: "Slate", value: "#64748b"},
	{name: "Black", value: "#111827"},
	{name: "White", value: "#ffffff"},
	{name: "Stone", value: "#a8a29e"},
	{name: "Gray", value: "#9ca3af"},
	{name: "Charcoal", value: "#374151"},
	{name: "Maroon", value: "#7f1d1d"},
	{name: "Ochre", value: "#b45309"},
	{name: "Olive", value: "#4d7c0f"},
	{name: "Forest", value: "#166534"},
	{name: "Navy", value: "#1e3a8a"},
	{name: "Lavender", value: "#c4b5fd"},
] as const;
const DEFAULT_CUSTOM_COLOR = "#8b5cf6";
const CUSTOM_COLOR_SHADE_COUNT = 6;
const COLOR_PALETTE_TABS = [
	{id: "disc", label: "Disc"},
	{id: "palettes", label: "Palettes"},
] as const;
const COLOR_WHEEL_HUE_RING_RADIUS_PERCENT = 40.25;
const COLOR_WHEEL_HUE_KEYBOARD_STEP = 2;
const COLOR_WHEEL_HUE_KEYBOARD_LARGE_STEP = 15;
const COLOR_WHEEL_KEYBOARD_STEP = 0.02;
const COLOR_WHEEL_KEYBOARD_LARGE_STEP = 0.1;
const COLOR_WHEEL_DISC_THUMB_SIZE_PX = 14;
const HSL_HUE_MIN = 0;
const HSL_HUE_MAX = 359;
const HSL_PERCENT_MIN = 0;
const HSL_PERCENT_MAX = 100;
const HSL_SLIDER_STEP = 1;
const HSL_SLIDER_SETTINGS = [
	{id: "hue", label: "Hue", min: HSL_HUE_MIN, max: HSL_HUE_MAX, step: HSL_SLIDER_STEP, ariaLabel: "Stroke color HSL hue"},
	{id: "saturation", label: "Saturation", min: HSL_PERCENT_MIN, max: HSL_PERCENT_MAX, step: HSL_SLIDER_STEP, ariaLabel: "Stroke color HSL saturation"},
	{id: "lightness", label: "Lightness", min: HSL_PERCENT_MIN, max: HSL_PERCENT_MAX, step: HSL_SLIDER_STEP, ariaLabel: "Stroke color HSL lightness"},
] as const;
const RGB_CHANNEL_MIN = 0;
const RGB_CHANNEL_MAX = 255;
const RGB_CHANNEL_STEP = 1;
const LAB_LIGHTNESS_MIN = 0;
const LAB_LIGHTNESS_MAX = 100;
const LAB_AB_MIN = -128;
const LAB_AB_MAX = 127;
const LAB_SLIDER_STEP = 1;
const COLOR_VALUE_MODES = [
	{id: "hsl", label: "HSL"},
	{id: "rgb", label: "RGB"},
	{id: "lab", label: "Lab"},
] as const;
const RGB_SLIDER_SETTINGS = [
	{id: "red", label: "Red", min: RGB_CHANNEL_MIN, max: RGB_CHANNEL_MAX, step: RGB_CHANNEL_STEP, ariaLabel: "Stroke color red channel"},
	{id: "green", label: "Green", min: RGB_CHANNEL_MIN, max: RGB_CHANNEL_MAX, step: RGB_CHANNEL_STEP, ariaLabel: "Stroke color green channel"},
	{id: "blue", label: "Blue", min: RGB_CHANNEL_MIN, max: RGB_CHANNEL_MAX, step: RGB_CHANNEL_STEP, ariaLabel: "Stroke color blue channel"},
] as const;
const LAB_SLIDER_SETTINGS = [
	{id: "labLightness", label: "Lightness", min: LAB_LIGHTNESS_MIN, max: LAB_LIGHTNESS_MAX, step: LAB_SLIDER_STEP, ariaLabel: "Stroke color Lab lightness"},
	{id: "labA", label: "A", min: LAB_AB_MIN, max: LAB_AB_MAX, step: LAB_SLIDER_STEP, ariaLabel: "Stroke color Lab a axis"},
	{id: "labB", label: "B", min: LAB_AB_MIN, max: LAB_AB_MAX, step: LAB_SLIDER_STEP, ariaLabel: "Stroke color Lab b axis"},
] as const;
const STALE_ELEMENT_SELECTOR = ".draw-in-canvas-control-group, .draw-in-canvas-render-layer, .draw-in-canvas-capture-layer, .draw-in-canvas-brush-controls, .draw-in-canvas-color-palette, .draw-in-canvas-stroke-settings-palette, .draw-in-canvas-brush-preview, .draw-in-canvas-stroke-width-preview, .draw-in-canvas-pen-cursor, .draw-in-canvas-scale-button, .draw-in-canvas-native-layer-menu, .draw-in-canvas-stroke-scale-menu-container";
const STALE_ELEMENT_CLASS = "draw-in-canvas-stale";
const BRUSH_POPOVER_OPEN_BODY_CLASS = "draw-in-canvas-color-palette-open";
const TINY_CONTROL_SCALE_CLASS = "draw-in-canvas-tiny-control-scale";
const TINY_CONTROL_BORDER_WIDTH = 1;
const TINY_CONTROL_CARD_SHADOW_Y = 0.5;
const TINY_CONTROL_CARD_SHADOW_BLUR = 1;
const TINY_CONTROL_CARD_SHADOW_SPREAD = 0.5;
const TINY_CONTROL_FOCUS_SPREAD = 2;
const TINY_CONTROL_RESIZER_SIZE = 20;
const TINY_CONTROL_CONNECTION_POINT_SIZE = 20;
const TINY_CONTROL_CONNECTION_BORDER_WIDTH = 3;
const TINY_CONTROL_EDGE_WIDTH = 2;
const TINY_CONTROL_EDGE_FOCUS_WIDTH = 5.5;
const TINY_CONTROL_EDGE_HIT_WIDTH = 24;
const TINY_CONTROL_SNAP_LINE_WIDTH = 1;
const TINY_CONTROL_SELECTION_BORDER_WIDTH = 2;
const TINY_CONTROL_GROUP_SELECTION_BORDER_WIDTH = 3;
const TINY_CONTROL_GROUP_SELECTION_RADIUS = 3;
const TINY_CONTROL_LABEL_GAP = 1;

interface StrokeBounds {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

interface RgbColor {
	r: number;
	g: number;
	b: number;
}

interface HsvColor {
	h: number;
	s: number;
	v: number;
}

interface HslColor {
	h: number;
	s: number;
	l: number;
}

interface LabColor {
	l: number;
	a: number;
	b: number;
}

interface ColorValueSliderConfig {
	readonly id: string;
	readonly label: string;
	readonly min: number;
	readonly max: number;
	readonly step: number;
	readonly ariaLabel: string;
}

interface ParsedColorValue {
	hexColor: string;
	fallbackHue?: number;
	hslColor?: HslColor;
	labColor?: LabColor;
}

type ResizeHandle = "nw" | "ne" | "se" | "sw";
type BrushSliderSetting = "size" | "opacity";
type ColorPaletteTarget = "brush" | "selection";
type StrokeSettingsPaletteTarget = "brush" | "selection";
type ColorPaletteTab = typeof COLOR_PALETTE_TABS[number]["id"];
type ColorValueMode = typeof COLOR_VALUE_MODES[number]["id"];
type ColorWheelControl = "hue" | "disc";
type HslSliderConfig = typeof HSL_SLIDER_SETTINGS[number];
type HslSliderSetting = HslSliderConfig["id"];
type CanvasPointMapper = (event: PointerEvent) => StrokePoint;

interface StrokeColorChange {
	strokeId: string;
	previousColor: string;
	nextColor: string;
}

interface StrokeStyleChange {
	strokeId: string;
	previousStyle: CanvasStrokeStyle;
	nextStyle: CanvasStrokeStyle;
}

interface StrokeRenderOptions {
	hasPressure?: boolean;
	isStart?: boolean;
	isEnd?: boolean;
}

type DrawingHistoryAction =
	| {type: "add-stroke"; stroke: CanvasStroke}
	| {type: "clear-strokes"; strokes: CanvasStroke[]}
	| {type: "delete-strokes"; strokes: CanvasStroke[]; indices: number[]}
	| {type: "recolor-strokes"; changes: StrokeColorChange[]}
	| {type: "restyle-strokes"; changes: StrokeStyleChange[]}
	| {type: "move-stroke"; strokeId: string; delta: StrokePoint}
	| {type: "move-strokes"; strokeIds: string[]; delta: StrokePoint}
	| {type: "resize-strokes"; strokeIds: string[]; origin: StrokePoint; scale: number}
	| {type: "reorder-strokes"; beforeStrokeIds: string[]; afterStrokeIds: string[]; selectedStrokeIds: string[]};

type DrawingHistoryShortcutAction = "undo" | "redo";

interface StrokeDragState {
	pointerId: number;
	strokeIds: string[];
	startPoint: StrokePoint;
	currentDelta: StrokePoint;
	strokeGroupEls: SVGGElement[];
	hasMoved: boolean;
}

interface StrokeResizeState {
	pointerId: number;
	strokeIds: string[];
	handle: ResizeHandle;
	origin: StrokePoint;
	referencePoint: StrokePoint;
	referenceDistance: number;
	currentScale: number;
	strokeGroupEls: SVGGElement[];
	hasMoved: boolean;
}

interface NativeSelectionDragState {
	pointerId: number;
	startPoint: StrokePoint;
	currentPoint: StrokePoint;
	initialSelectedStrokeIds: Set<string>;
	isAdditive: boolean;
	hasMoved: boolean;
}

interface EraserDragState {
	pointerId: number;
	erasedStrokes: CanvasStroke[];
	erasedIndices: number[];
	erasedStrokeIds: Set<string>;
	originalIndexByStrokeId: Map<string, number>;
	pendingPoints: StrokePoint[];
	lastProcessedPoint: StrokePoint | null;
}

interface SelectionBounds {
	bounds: StrokeBounds;
	padding: number;
}

interface NativeEdgePathOverride {
	originalPathData: string | null;
	patchedPathData: string;
}

interface NativeCanvasViewport extends NativeCanvasCoordinateSource {
	getViewportBBox?: () => StrokeBounds | null;
}

type CanvasViewWithCanvasViewport = CanvasTarget["view"] & {
	canvas?: NativeCanvasViewport | null;
};

interface TiledRasterRenderRequest {
	viewportBounds: StrokeBounds;
	entries: RasterTileEntry[];
	rasterViewportKey: string;
}

interface RasterTileCacheRecord {
	key: string;
	foreignObjectEl: SVGForeignObjectElement;
	canvasEl: HTMLCanvasElement;
	bounds: StrokeBounds;
	strokeIds: string[];
	strokeCount: number;
	lastUsedAt: number;
	isSetupComplete: boolean;
	isSettingUp: boolean;
	setupGeneration: number | null;
	isRendered: boolean;
	isRendering: boolean;
}

interface RasterTileRenderJob {
	record: RasterTileCacheRecord;
	strokeIndex: number;
	currentFilter: string;
	rasterScale: number;
	renderGeneration: number;
	context: CanvasRenderingContext2D | null;
}

interface RasterTileSetupJob {
	entries: RasterTileEntry[];
	records: RasterTileCacheRecord[];
	range: RasterTileRange;
	columnCount: number;
	tileWorldSize: number;
	rasterBounds: StrokeBounds;
	screenScale: number;
	strokeIndex: number;
	renderGeneration: number;
}

interface RasterTileInvalidationGeometry {
	bounds: StrokeBounds | null;
	strokeWidth: number;
}

interface ToolbarPressState {
	pointerId: number;
	timeoutId: number;
	didOpenPalette: boolean;
}

interface BrushPreviewState {
	pointerId: number;
	triggerEl: HTMLElement;
	setting: BrushSliderSetting;
	x: number;
	y: number;
}

interface PenCursorPosition {
	x: number;
	y: number;
}

export function hideAllDrawInCanvasElements(root: ParentNode): void {
	const elements = Array.from(root.querySelectorAll<Element>(STALE_ELEMENT_SELECTOR));

	for (const element of elements) {
		element.classList.add(STALE_ELEMENT_CLASS);
	}
}

function hideStaleDrawInCanvasElements(root: ParentNode, ownedElements: ReadonlySet<Element>): void {
	const elements = Array.from(root.querySelectorAll<Element>(STALE_ELEMENT_SELECTOR));

	for (const element of elements) {
		element.classList.toggle(STALE_ELEMENT_CLASS, !ownedElements.has(element));
	}
}

export class DrawingLayer {
	private readonly app: App;
	private readonly target: CanvasTarget;
	private readonly requestToggleDrawingMode: () => void;
	private readonly requestSetStrokeColor: (color: string) => void;
	private readonly requestSetStrokeWidth: (width: number) => void;
	private readonly requestSetStrokeHardness: (hardness: number) => void;
	private readonly requestSetStrokeOpacity: (opacity: number) => void;
	private readonly requestSetFreehandSliderValue: (setting: FreehandSliderSetting, value: number) => void;
	private readonly requestSetBeautifulStrokes: (enabled: boolean) => void;
	private readonly nativeCanvasLimits: NativeCanvasInteractionLimits;
	private readonly nativeElementScaleControls: NativeCanvasElementScaleControls;
	private settings: DrawInCanvasSettings;
	private drawingData: CanvasDrawingData = createEmptyDrawingData();
	private readonly strokeById = new Map<string, CanvasStroke>();
	private readonly strokeGroupById = new Map<string, SVGGElement>();
	private readonly strokeBatchEls: SVGPathElement[] = [];
	private lastRenderedBatchEl: SVGPathElement | null = null;
	private lastRenderedBatchKey: string | null = null;
	private readonly pendingCommitPreviewEls: (SVGGElement | null)[] = [];
	private commitRenderFrameId: number | null = null;
	private readonly strokeRasterEls: SVGForeignObjectElement[] = [];
	private readonly strokeRasterTileEls: SVGForeignObjectElement[] = [];
	private readonly rasterTileCache = new Map<string, RasterTileCacheRecord>();
	private readonly rasterTileRenderJobs: RasterTileRenderJob[] = [];
	private readonly rasterTileSetupJobs: RasterTileSetupJob[] = [];
	private rasterTileSetupFrameId: number | null = null;
	private rasterTileRenderFrameId: number | null = null;
	private rasterTileRenderGeneration = 0;
	private rasterTileUsageCounter = 0;
	private readonly rasterRenderFrameIds = new Set<number>();
	private rasterRenderGeneration = 0;
	private readonly strokeBoundsById = new Map<string, StrokeBounds>();
	private readonly strokeSpatialIndex = new StrokeSpatialIndex();
	private readonly strokePathCache = new StrokePathCache();
	private captureEl: HTMLDivElement | null = null;
	private captureParentEl: HTMLElement | null = null;
	private svgEl: SVGSVGElement | null = null;
	private strokeInteractionEl: HTMLElement | null = null;
	private toolbarGroupEl: HTMLElement | null = null;
	private toolbarButtonEl: HTMLElement | null = null;
	private selectButtonEl: HTMLElement | null = null;
	private toolbarControlsEl: HTMLElement | null = null;
	private toolbarControlsOriginalZIndex: string | null = null;
	private colorPaletteEl: HTMLElement | null = null;
	private strokeSettingsPaletteEl: HTMLElement | null = null;
	private brushControlsEl: HTMLElement | null = null;
	private brushColorButtonEl: HTMLButtonElement | null = null;
	private brushSettingsButtonEl: HTMLButtonElement | null = null;
	private colorPaletteTriggerEl: HTMLElement | null = null;
	private strokeSettingsPaletteTriggerEl: HTMLElement | null = null;
	private colorPaletteTarget: ColorPaletteTarget = "brush";
	private strokeSettingsPaletteTarget: StrokeSettingsPaletteTarget = "brush";
	private customColorHex = DEFAULT_CUSTOM_COLOR;
	private colorPaletteTab: ColorPaletteTab = "disc";
	private colorWheelHsv = getColorWheelHsv(DEFAULT_CUSTOM_COLOR);
	private colorValueMode: ColorValueMode = "hsl";
	private colorValueHsl = getColorWheelHsl(DEFAULT_CUSTOM_COLOR);
	private preserveHslColorValueForHex: string | null = null;
	private colorValueLab = getColorValueLab(DEFAULT_CUSTOM_COLOR);
	private preserveLabColorValueForHex: string | null = null;
	private shouldSelectCustomColorHexOnClick = false;
	private toolbarPressState: ToolbarPressState | null = null;
	private brushPreviewEl: HTMLElement | null = null;
	private brushPreviewState: BrushPreviewState | null = null;
	private penCursorEl: HTMLElement | null = null;
	private pendingPenCursorPosition: PenCursorPosition | null = null;
	private penCursorFrameId: number | null = null;
	private penCursorAppearanceKey = "";
	private undoButtonEl: HTMLElement | null = null;
	private redoButtonEl: HTMLElement | null = null;
	private activeStroke: CanvasStroke | null = null;
	private activeStrokeGroupEl: SVGGElement | null = null;
	private activeStrokePathEl: SVGPathElement | null = null;
	private activeStrokePreviewFrameId: number | null = null;
	private activeStrokePointerId: number | null = null;
	private activeStrokePointerType: string | null = null;
	private activeStrokeHasPressure = false;
	private activeStrokePointMapper: CanvasPointMapper | null = null;
	private readonly stylusPriorityPalmRejection = new StylusPriorityPalmRejection();
	private activeStrokePreviewCommittedPointIndex = 0;
	private readonly activeStrokePreviewChunkPathEls: SVGPathElement[] = [];
	private readonly selectedStrokeIds = new Set<string>();
	private selectionBoxEl: SVGRectElement | null = null;
	private readonly selectionHandleEls: SVGRectElement[] = [];
	private strokeScaleMenuContainerEl: HTMLElement | null = null;
	private pendingSelectedStrokeRecolorChanges: StrokeColorChange[] | null = null;
	private pendingSelectedStrokeStyleChanges: StrokeStyleChange[] | null = null;
	private dragState: StrokeDragState | null = null;
	private resizeState: StrokeResizeState | null = null;
	private nativeSelectionDragState: NativeSelectionDragState | null = null;
	private eraserDragState: EraserDragState | null = null;
	private eraserHitTestFrameId: number | null = null;
	private interactionCursorFrameId: number | null = null;
	private pendingInteractionCursorEvent: PointerEvent | null = null;
	private mutationObserver: MutationObserver | null = null;
	private isObservingCanvasAttributes: boolean | null = null;
	private domSyncFrameId: number | null = null;
	private pendingDomSyncFlags: CanvasDomMutationSyncFlags | null = null;
	private renderViewportObserver: MutationObserver | null = null;
	private renderViewportObservedEl: HTMLElement | null = null;
	private renderViewportFrameId: number | null = null;
	private renderedStrokeIds: string[] = [];
	private renderedSelectedStrokeIds: string[] = [];
	private renderedRasterViewportKey = "";
	private saveTimeoutId: number | null = null;
	private hasPendingSave = false;
	private saveInFlight = false;
	private pendingSelfWriteCount = 0;
	private readonly canvasDocumentCache: CanvasDocumentCache = {canvasDocument: null};
	private vaultModifyEventRef: EventRef | null = null;
	private positionedEl: HTMLElement | null = null;
	private previousPosition = "";
	private suppressNextNativeUndoClick = false;
	private suppressNextNativeRedoClick = false;
	private isSpaceKeyPressed = false;
	private interactionCursor: string | null = null;
	private tinyControlScaleWrapperEl: HTMLElement | null = null;
	private tinyControlScaleKey = "";
	private readonly nativeEdgePathOverrides = new Map<SVGPathElement, NativeEdgePathOverride>();
	private readonly captureDisposers: Array<() => void> = [];
	private readonly toolbarDisposers: Array<() => void> = [];
	private readonly colorPaletteDisposers: Array<() => void> = [];
	private readonly strokeSettingsPaletteDisposers: Array<() => void> = [];
	private readonly brushControlsDisposers: Array<() => void> = [];
	private readonly brushPreviewDisposers: Array<() => void> = [];
	private readonly renderDisposers: Array<() => void> = [];
	private readonly strokeInteractionDisposers: Array<() => void> = [];
	private readonly canvasHistoryButtonDisposers: Array<() => void> = [];
	private readonly strokeScaleMenuDisposers: Array<() => void> = [];
	private readonly undoStack: DrawingHistoryAction[] = [];
	private readonly redoStack: DrawingHistoryAction[] = [];

	constructor(
		app: App,
		target: CanvasTarget,
		settings: DrawInCanvasSettings,
		requestToggleDrawingMode: () => void,
		requestSetStrokeColor: (color: string) => void,
		requestSetStrokeWidth: (width: number) => void,
		requestSetStrokeHardness: (hardness: number) => void,
		requestSetStrokeOpacity: (opacity: number) => void,
		requestSetFreehandSliderValue: (setting: FreehandSliderSetting, value: number) => void,
		requestSetBeautifulStrokes: (enabled: boolean) => void,
	) {
		this.app = app;
		this.target = target;
		this.nativeCanvasLimits = new NativeCanvasInteractionLimits(target);
		this.nativeElementScaleControls = new NativeCanvasElementScaleControls(target);
		this.settings = {...settings};
		this.customColorHex = normalizeHexColor(settings.strokeColor) ?? DEFAULT_CUSTOM_COLOR;
		this.colorWheelHsv = getColorWheelHsv(this.customColorHex, this.colorWheelHsv.h);
		this.colorValueHsl = getColorWheelHsl(this.customColorHex, this.colorWheelHsv.h);
		this.colorValueLab = getColorValueLab(this.customColorHex);
		this.requestToggleDrawingMode = requestToggleDrawingMode;
		this.requestSetStrokeColor = requestSetStrokeColor;
		this.requestSetStrokeWidth = requestSetStrokeWidth;
		this.requestSetStrokeHardness = requestSetStrokeHardness;
		this.requestSetStrokeOpacity = requestSetStrokeOpacity;
		this.requestSetFreehandSliderValue = requestSetFreehandSliderValue;
		this.requestSetBeautifulStrokes = requestSetBeautifulStrokes;
	}

	async start(): Promise<void> {
		this.vaultModifyEventRef = this.app.vault.on("modify", (modifiedFile) => {
			if (modifiedFile.path !== this.target.file.path) {
				return;
			}

			if (this.pendingSelfWriteCount > 0) {
				this.pendingSelfWriteCount--;
				return;
			}

			this.canvasDocumentCache.canvasDocument = null;
		});

		const loadResult = await loadCanvasDrawingDataWithMetadata(this.app, this.target.file, this.settings);
		this.drawingData = loadResult.data;
		this.hasPendingSave = loadResult.didBackfillStrokeHandwriting;
		this.rebuildStrokeIndex();
		this.mountRenderLayer();
		this.injectToolbarButton();
		this.observeCanvasDom();
		this.syncTinyCanvasFeatureState();
	}

	async stop(): Promise<void> {
		if (this.vaultModifyEventRef) {
			this.app.vault.offref(this.vaultModifyEventRef);
			this.vaultModifyEventRef = null;
		}

		if (this.saveTimeoutId !== null) {
			window.clearTimeout(this.saveTimeoutId);
			this.saveTimeoutId = null;
		}

		if (this.hasPendingSave) {
			void this.saveNow();
		}

		this.disableDrawingMode();
		this.closeBrushPopovers();
		this.removeToolbarButton();
		this.removeCanvasHistoryButtonListeners();
		this.removeStrokeInteractionListeners();

		this.mutationObserver?.disconnect();
		this.mutationObserver = null;
		this.isObservingCanvasAttributes = null;

		if (this.domSyncFrameId !== null) {
			window.cancelAnimationFrame(this.domSyncFrameId);
			this.domSyncFrameId = null;
			this.pendingDomSyncFlags = null;
		}

		if (this.commitRenderFrameId !== null) {
			window.cancelAnimationFrame(this.commitRenderFrameId);
			this.commitRenderFrameId = null;
		}

		if (this.eraserHitTestFrameId !== null) {
			window.cancelAnimationFrame(this.eraserHitTestFrameId);
			this.eraserHitTestFrameId = null;
		}

		if (this.interactionCursorFrameId !== null) {
			window.cancelAnimationFrame(this.interactionCursorFrameId);
			this.interactionCursorFrameId = null;
		}
		this.pendingInteractionCursorEvent = null;

		this.pendingCommitPreviewEls.length = 0;

		this.disconnectRenderViewportObserver();

		if (this.renderViewportFrameId !== null) {
			window.cancelAnimationFrame(this.renderViewportFrameId);
			this.renderViewportFrameId = null;
		}

		this.cancelActiveStrokePreviewUpdate();
		this.cancelPendingRasterRenders();
		this.clearRasterTileCache();
		this.strokePathCache.clear();

		for (const dispose of this.renderDisposers.splice(0)) {
			dispose();
		}

		this.clearNativeSelectionDrag();
		if (this.resizeState) {
			this.clearStrokeResizeTransform(this.resizeState);
			this.resizeState = null;
		}
		this.svgEl?.remove();
		this.svgEl = null;
		this.removeSelectionOverlay();
		this.strokeGroupById.clear();

		if (this.saveTimeoutId !== null) {
			window.clearTimeout(this.saveTimeoutId);
			this.saveTimeoutId = null;
		}

		this.clearTinyControlScale();
		this.nativeCanvasLimits.dispose();
		this.nativeElementScaleControls.dispose();

		await this.saveNow();
	}

	isDrawingEnabled(): boolean {
		return this.captureEl !== null;
	}

	enableDrawingMode(): void {
		if (this.captureEl) {
			return;
		}

		this.dragState = null;
		this.resizeState = null;
		this.clearNativeSelectionDrag();
		this.selectStrokes([]);
		this.mountRenderLayer();
		this.mountCaptureLayer();
		this.syncBrushControlsMountState();
		this.syncToolbarButton();
	}

	disableDrawingMode(): void {
		this.finishActiveStroke();
		this.removePenCursor();

		for (const dispose of this.captureDisposers.splice(0)) {
			dispose();
		}

		this.captureEl?.remove();
		this.captureEl = null;
		this.captureParentEl?.classList.remove("draw-in-canvas-capturing");
		this.captureParentEl = null;

		this.syncBrushControlsMountState();

		if (this.positionedEl) {
			this.positionedEl.setCssStyles({position: this.previousPosition});
			this.positionedEl = null;
			this.previousPosition = "";
		}

		this.syncToolbarButton();
	}

	setSettings(settings: DrawInCanvasSettings): void {
		const shouldRerenderStrokes = shouldRerenderForSettingsChange(this.settings, settings);
		const shouldResyncStrokeScaleMenu = this.settings.allowTinyCanvasElements !== settings.allowTinyCanvasElements;

		this.settings = {...settings};
		this.syncCanvasDomObserver();
		const didTinyControlScaleChange = this.syncTinyCanvasFeatureState();

		if ((shouldResyncStrokeScaleMenu || didTinyControlScaleChange) && this.selectedStrokeIds.size > 0) {
			this.renderSelectionBox();
		}
		this.updateCustomColorFromStrokeColor();
		this.syncToolbarButton();
		this.syncColorPaletteSelection();
		this.syncStrokeSettingsPaletteControls();
		this.syncBrushControls();

		if (!this.settings.usePenCursorFallback) {
			this.hidePenCursor();
		} else {
			this.penCursorAppearanceKey = "";
		}

		if (shouldRerenderStrokes) {
			this.clearRasterTileCache();
			this.strokePathCache.clear();
			if (this.activeStroke) {
				this.resetActiveStrokePreviewState();
				this.updateActiveStrokePreview();
			} else {
				this.renderStrokes();
			}
		}
	}

	async clear(): Promise<void> {
		this.finishActiveStroke();
		this.commitPendingSelectedStrokeRecolor();

		if (this.drawingData.strokes.length === 0) {
			return;
		}

		this.pushHistory({
			type: "clear-strokes",
			strokes: cloneStrokes(this.drawingData.strokes),
		});
		this.drawingData = {
			...createEmptyDrawingData(),
			colorHistory: this.drawingData.colorHistory,
		};
		this.rebuildStrokeIndex();
		this.selectStrokes([]);
		this.renderStrokes();
		this.hasPendingSave = true;
		await this.saveNow();
	}

	async undoLastStroke(): Promise<boolean> {
		this.finishActiveStroke();
		this.commitPendingSelectedStrokeRecolor();
		const action = this.undoStack.pop();

		if (!action) {
			return false;
		}

		this.applyHistoryAction(action, "undo");
		this.redoStack.push(cloneHistoryAction(action));
		this.hasPendingSave = true;
		this.syncCanvasUndoRedoButtons();
		await this.saveNow();
		return true;
	}

	async redoLastStroke(): Promise<boolean> {
		this.finishActiveStroke();
		this.commitPendingSelectedStrokeRecolor();
		const action = this.redoStack.pop();

		if (!action) {
			return false;
		}

		this.applyHistoryAction(action, "redo");
		this.undoStack.push(cloneHistoryAction(action));
		this.hasPendingSave = true;
		this.syncCanvasUndoRedoButtons();
		await this.saveNow();
		return true;
	}

	private mountCaptureLayer(): void {
		const captureParentEl = this.findCanvasWrapperEl();
		this.ensurePositioned(captureParentEl);
		captureParentEl.classList.add("draw-in-canvas-capturing");

		const captureEl = activeDocument.createElement("div");
		captureEl.classList.add("draw-in-canvas-capture-layer");
		captureEl.tabIndex = 0;

		captureParentEl.appendChild(captureEl);
		this.captureEl = captureEl;
		this.captureParentEl = captureParentEl;
		this.hideStaleElements();

		this.captureDisposers.push(
			this.addListener(captureEl, "pointerdown", this.handlePointerDown),
			this.addListener(captureEl, "pointermove", this.handlePointerMove),
			this.addListener(captureEl, "pointerup", this.handlePointerUp),
			this.addListener(captureEl, "pointercancel", this.handlePointerUp),
			this.addListener(captureEl, "pointerleave", this.handlePointerLeave),
			this.addListener(captureEl, "keydown", this.handleKeyDown),
			this.addListener(window, "blur", this.handleCaptureWindowBlur),
		);

		window.requestAnimationFrame(() => captureEl.focus({preventScroll: true}));
	}

	private mountRenderLayer(): void {
		const worldEl = this.findCanvasWorldEl();
		let svgEl = this.svgEl;
		let shouldRender = false;

		if (!svgEl) {
			svgEl = activeDocument.createElementNS(SVG_NS, "svg");
			svgEl.classList.add("draw-in-canvas-render-layer");
			svgEl.setAttribute("aria-hidden", "true");
			svgEl.setAttribute("focusable", "false");
			this.svgEl = svgEl;
			shouldRender = true;
		}

		if (svgEl.parentElement !== worldEl || worldEl.lastElementChild !== svgEl) {
			worldEl.appendChild(svgEl);
			shouldRender = true;
		}

		this.syncRenderViewportObserver(worldEl);

		if (shouldRender) {
			this.renderStrokes();
		} else {
			this.syncVisibleStrokeElements();
		}

		this.syncStrokeInteractionListeners();

		this.hideStaleElements();
	}

	private injectToolbarButton(): void {
		const controlsEl = this.target.containerEl.querySelector<HTMLElement>(".canvas-controls");

		if (!controlsEl) {
			return;
		}

		this.syncCanvasHistoryButtonListeners(controlsEl);

		if (this.toolbarGroupEl?.isConnected && this.toolbarGroupEl.parentElement === controlsEl) {
			this.ensureToolbarControlsAboveCaptureLayer(controlsEl);
			this.syncToolbarButton();
			return;
		}

		this.removeToolbarButton();
		this.ensureToolbarControlsAboveCaptureLayer(controlsEl);

		const groupEl = activeDocument.createElement("div");
		groupEl.classList.add("canvas-control-group", "mod-raised", "draw-in-canvas-control-group");

		const selectButtonEl = activeDocument.createElement("div");
		selectButtonEl.classList.add("canvas-control-item", "draw-in-canvas-control-item", "draw-in-canvas-select-control-item");
		selectButtonEl.setAttribute("aria-label", "Select canvas items (1)");
		selectButtonEl.setAttribute("data-tooltip-position", "left");
		selectButtonEl.setAttribute("role", "button");
		selectButtonEl.setAttribute("aria-keyshortcuts", "1");
		selectButtonEl.tabIndex = 0;
		setIcon(selectButtonEl, "mouse-pointer-2");

		const buttonEl = activeDocument.createElement("div");
		buttonEl.classList.add("canvas-control-item", "draw-in-canvas-control-item", "draw-in-canvas-pencil-control-item");
		buttonEl.setAttribute("aria-label", "Toggle drawing mode. Long press or press the down arrow for stroke color");
		buttonEl.setAttribute("data-tooltip-position", "left");
		buttonEl.setAttribute("role", "button");
		buttonEl.setAttribute("aria-haspopup", "dialog");
		buttonEl.setAttribute("aria-expanded", "false");
		buttonEl.tabIndex = 0;
		setIcon(buttonEl, "pencil");

		groupEl.append(selectButtonEl, buttonEl);
		controlsEl.insertBefore(groupEl, getZoomControlGroup(controlsEl));

		this.toolbarGroupEl = groupEl;
		this.selectButtonEl = selectButtonEl;
		this.toolbarButtonEl = buttonEl;
		this.toolbarDisposers.push(
			this.addListener(selectButtonEl, "pointerdown", this.handleSelectToolbarPointerDown),
			this.addListener(selectButtonEl, "keydown", this.handleSelectToolbarKeyDown),
			this.addListener(buttonEl, "pointerdown", this.handleToolbarPointerDown),
			this.addListener(buttonEl, "pointerup", this.handleToolbarPointerUp),
			this.addListener(buttonEl, "pointercancel", this.handleToolbarPointerCancel),
			this.addListener(buttonEl, "keydown", this.handleToolbarKeyDown),
		);
		this.syncToolbarButton();
		this.hideStaleElements();
	}

	private removeToolbarButton(): void {
		this.closeBrushPopovers();
		this.clearToolbarPressState();
		this.restoreToolbarControlsZIndex();
		for (const dispose of this.toolbarDisposers.splice(0)) {
			dispose();
		}

		this.toolbarGroupEl?.remove();
		this.toolbarGroupEl = null;
		this.toolbarButtonEl = null;
		this.selectButtonEl = null;
	}

	private ensureToolbarControlsAboveCaptureLayer(controlsEl: HTMLElement): void {
		if (this.toolbarControlsEl && this.toolbarControlsEl !== controlsEl) {
			this.restoreToolbarControlsZIndex();
		}

		if (!this.toolbarControlsEl) {
			this.toolbarControlsEl = controlsEl;
			this.toolbarControlsOriginalZIndex = controlsEl.style.zIndex;
		}

		const currentZIndex = Number.parseInt(window.getComputedStyle(controlsEl).zIndex, 10);

		if (!Number.isFinite(currentZIndex) || currentZIndex <= CAPTURE_LAYER_Z_INDEX) {
			controlsEl.style.zIndex = MIN_TOOLBAR_CONTROLS_Z_INDEX.toString();
		}
	}

	private restoreToolbarControlsZIndex(): void {
		if (!this.toolbarControlsEl) {
			return;
		}

		this.toolbarControlsEl.style.zIndex = this.toolbarControlsOriginalZIndex ?? "";
		this.toolbarControlsEl = null;
		this.toolbarControlsOriginalZIndex = null;
	}

	private syncToolbarButton(): void {
		if (!this.toolbarButtonEl) {
			return;
		}

		const isEnabled = this.isDrawingEnabled();
		this.selectButtonEl?.classList.toggle("is-active", !isEnabled);
		this.selectButtonEl?.setAttribute("aria-pressed", (!isEnabled).toString());
		this.toolbarButtonEl.classList.toggle("is-active", isEnabled);
		this.toolbarButtonEl.setAttribute("aria-pressed", isEnabled.toString());
		this.toolbarButtonEl.setCssProps({"--draw-in-canvas-current-color": this.settings.strokeColor});
		this.syncColorPaletteExpandedState();
		this.syncStrokeSettingsPaletteExpandedState();
	}

	private syncBrushControlsMountState(): void {
		if (!shouldShowStrokeControls(this.getStrokeControlsState())) {
			this.removeBrushControls();
			return;
		}

		this.mountBrushControls();
	}

	private getStrokeControlsState(): {isDrawingEnabled: boolean; selectedStrokeCount: number} {
		return {
			isDrawingEnabled: this.isDrawingEnabled(),
			selectedStrokeCount: this.selectedStrokeIds.size,
		};
	}

	private getBrushControlsTarget(): StrokeControlsMode {
		return getStrokeControlsMode(this.getStrokeControlsState());
	}

	private mountBrushControls(): void {
		if (!shouldShowStrokeControls(this.getStrokeControlsState())) {
			this.removeBrushControls();
			return;
		}

		const controlsParentEl = this.findCanvasWrapperEl();

		if (this.brushControlsEl?.isConnected && this.brushControlsEl.parentElement === controlsParentEl) {
			this.syncBrushControls();
			this.hideStaleElements();
			return;
		}

		this.removeBrushControls();

		const controlsEl = activeDocument.createElement("div");
		controlsEl.classList.add("draw-in-canvas-brush-controls");
		controlsEl.setAttribute("role", "group");
		const colorButtonEl = this.createBrushColorButtonEl();
		const settingsButtonEl = this.createBrushSettingsButtonEl();

		controlsEl.append(
			this.createBrushSizeSliderControlEl(),
			colorButtonEl,
			settingsButtonEl,
			this.createBrushOpacitySliderControlEl(),
		);

		controlsParentEl.appendChild(controlsEl);
		this.brushControlsEl = controlsEl;
		this.syncBrushControls();
		this.hideStaleElements();
	}

	private removeBrushControls(): void {
		this.closeBrushPopovers();
		this.closeBrushPreview();

		for (const dispose of this.brushControlsDisposers.splice(0)) {
			dispose();
		}

		this.brushControlsEl?.remove();
		this.brushControlsEl = null;
		this.brushColorButtonEl = null;
		this.brushSettingsButtonEl = null;
	}

	private createBrushSizeSliderControlEl(): HTMLElement {
		const sliderEl = createBrushSliderControlEl(
			"size",
			getStrokeSizeSliderLabel(this.getBrushControlsTarget()),
			"draw-in-canvas-brush-size-value",
			formatStrokeWidth(normalizeStrokeWidth(this.getBrushControlsStyle().width)),
		);
		sliderEl.classList.add("draw-in-canvas-brush-size-slider");

		this.brushControlsDisposers.push(
			this.addListener(sliderEl, "pointerdown", this.handleBrushSliderPointerDown),
			this.addListener(sliderEl, "pointermove", this.handleBrushSliderPointerMove),
			this.addListener(sliderEl, "pointerup", this.handleBrushSliderPointerUp),
			this.addListener(sliderEl, "pointercancel", this.handleBrushSliderPointerUp),
			this.addListener(sliderEl, "keydown", this.handleBrushSliderKeyDown),
		);

		return sliderEl;
	}

	private createBrushColorButtonEl(): HTMLButtonElement {
		const buttonEl = activeDocument.createElement("button");
		buttonEl.type = "button";
		buttonEl.classList.add("draw-in-canvas-brush-color-button");
		buttonEl.setAttribute("aria-haspopup", "dialog");
		buttonEl.setAttribute("aria-expanded", (this.colorPaletteEl?.isConnected ?? false).toString());
		this.brushColorButtonEl = buttonEl;

		this.brushControlsDisposers.push(
			this.addListener(buttonEl, "pointerdown", this.handleBrushButtonPointerDown),
			this.addListener(buttonEl, "click", this.handleBrushColorButtonClick),
			this.addListener(buttonEl, "keydown", this.handleBrushButtonKeyDown),
		);

		return buttonEl;
	}

	private createBrushSettingsButtonEl(): HTMLButtonElement {
		const buttonEl = activeDocument.createElement("button");
		buttonEl.type = "button";
		buttonEl.classList.add("draw-in-canvas-brush-settings-button");
		buttonEl.setAttribute("aria-haspopup", "dialog");
		buttonEl.setAttribute("aria-expanded", (this.strokeSettingsPaletteEl?.isConnected ?? false).toString());
		setIcon(buttonEl, "sliders-horizontal");
		this.brushSettingsButtonEl = buttonEl;

		this.brushControlsDisposers.push(
			this.addListener(buttonEl, "pointerdown", this.handleBrushButtonPointerDown),
			this.addListener(buttonEl, "click", this.handleBrushSettingsButtonClick),
			this.addListener(buttonEl, "keydown", this.handleBrushButtonKeyDown),
		);

		return buttonEl;
	}

	private createBrushOpacitySliderControlEl(): HTMLElement {
		const sliderEl = createBrushSliderControlEl(
			"opacity",
			getStrokeOpacitySliderLabel(this.getBrushControlsTarget()),
			"draw-in-canvas-brush-opacity-value",
			formatStrokeOpacity(normalizeStrokeOpacity(this.getBrushControlsStyle().opacity)),
		);
		sliderEl.classList.add("draw-in-canvas-brush-opacity-slider");

		this.brushControlsDisposers.push(
			this.addListener(sliderEl, "pointerdown", this.handleBrushSliderPointerDown),
			this.addListener(sliderEl, "pointermove", this.handleBrushSliderPointerMove),
			this.addListener(sliderEl, "pointerup", this.handleBrushSliderPointerUp),
			this.addListener(sliderEl, "pointercancel", this.handleBrushSliderPointerUp),
			this.addListener(sliderEl, "keydown", this.handleBrushSliderKeyDown),
		);

		return sliderEl;
	}

	private syncBrushControls(): void {
		if (!this.brushControlsEl) {
			return;
		}

		const mode = this.getBrushControlsTarget();
		const style = this.getBrushControlsStyle();

		this.brushControlsEl.setAttribute("aria-label", getStrokeControlsGroupLabel(mode));
		this.brushControlsEl.setCssProps({
			"--draw-in-canvas-current-color": this.getStrokeColorForTarget(mode),
		});

		this.syncColorPaletteExpandedState();
		this.syncStrokeSettingsPaletteExpandedState();

		this.syncBrushSlider(
			"size",
			".draw-in-canvas-brush-size-slider",
			".draw-in-canvas-brush-size-value",
			normalizeStrokeWidth(style.width),
			formatStrokeWidth,
			getStrokeSizeSliderLabel(mode),
		);
		this.syncBrushSlider(
			"opacity",
			".draw-in-canvas-brush-opacity-slider",
			".draw-in-canvas-brush-opacity-value",
			normalizeStrokeOpacity(style.opacity),
			formatStrokeOpacity,
			getStrokeOpacitySliderLabel(mode),
		);
	}

	private syncBrushSlider(
		setting: BrushSliderSetting,
		sliderSelector: string,
		valueSelector: string,
		value: number,
		formatValue: (value: number) => string,
		label: string,
	): void {
		const bounds = getBrushSliderBounds(setting);
		const valueText = formatValue(value);
		const sliderEl = this.brushControlsEl?.querySelector<HTMLElement>(sliderSelector);
		const valueEl = this.brushControlsEl?.querySelector<HTMLElement>(valueSelector);
		const labelEl = sliderEl?.querySelector<HTMLElement>(".draw-in-canvas-brush-slider-label");

		if (sliderEl) {
			sliderEl.title = `${label}: ${valueText}`;
			sliderEl.setCssProps({"--draw-in-canvas-brush-slider-position": formatBrushSliderThumbPosition(setting, value)});
			sliderEl.setAttribute("aria-valuemin", bounds.min.toString());
			sliderEl.setAttribute("aria-valuemax", bounds.max.toString());
			sliderEl.setAttribute("aria-valuenow", normalizeBrushSliderValue(setting, value).toString());
			sliderEl.setAttribute("aria-valuetext", valueText);
		}

		if (labelEl) {
			labelEl.textContent = label;
		}

		if (valueEl) {
			valueEl.textContent = valueText;
		}
	}

	private toggleColorPalette(target: ColorPaletteTarget = "brush"): void {
		if (this.colorPaletteEl?.isConnected && this.colorPaletteTarget === target) {
			this.closeColorPalette();
			return;
		}

		this.openColorPalette(target);
	}

	private toggleStrokeSettingsPalette(target: StrokeSettingsPaletteTarget = "brush"): void {
		if (this.strokeSettingsPaletteEl?.isConnected && this.strokeSettingsPaletteTarget === target) {
			this.closeStrokeSettingsPalette();
			return;
		}

		this.openStrokeSettingsPalette(target);
	}

	private openColorPalette(target: ColorPaletteTarget = "brush"): void {
		if (target === "brush" && !this.isDrawingEnabled()) {
			this.enableDrawingMode();
		}

		if (target === "selection" && this.selectedStrokeIds.size === 0) {
			return;
		}

		if (this.colorPaletteEl?.isConnected && this.colorPaletteTarget !== target) {
			this.closeColorPalette();
		}

		this.colorPaletteTarget = target;
		this.updateCustomColorFromStrokeColor();

		const triggerEl = this.getColorPaletteTriggerEl(target);

		if (!triggerEl) {
			this.colorPaletteTarget = "brush";
			return;
		}

		this.closeStrokeSettingsPalette();
		this.colorPaletteTriggerEl = triggerEl;

		if (this.colorPaletteEl?.isConnected) {
			this.syncColorPaletteSelection();
			this.syncColorPaletteTabControls();
			this.positionColorPalette();
			this.syncColorPaletteExpandedState();
			this.syncPopoverOpenBodyClass();
			return;
		}

		this.closeColorPalette();
		this.colorPaletteTarget = target;
		this.colorPaletteTriggerEl = triggerEl;

		const paletteEl = activeDocument.createElement("div");
		paletteEl.classList.add("draw-in-canvas-color-palette");
		paletteEl.setAttribute("role", "dialog");

		const paletteLabelEl = activeDocument.createElement("span");
		paletteLabelEl.id = createStrokeId();
		paletteLabelEl.classList.add("draw-in-canvas-visually-hidden");
		paletteLabelEl.textContent = target === "selection" ? "Selected stroke color" : "Stroke color";
		paletteEl.setAttribute("aria-labelledby", paletteLabelEl.id);
		paletteEl.appendChild(paletteLabelEl);

		const panelIds: Record<ColorPaletteTab, string> = {
			disc: createStrokeId(),
			palettes: createStrokeId(),
		};
		const swatchEls: HTMLButtonElement[] = [];
		const panelsEl = activeDocument.createElement("div");
		panelsEl.classList.add("draw-in-canvas-color-palette-panels");
		panelsEl.append(
			this.createColorDiscPanelEl(panelIds.disc),
			this.createPresetPalettePanelEl(panelIds.palettes, swatchEls),
		);

		paletteEl.append(
			this.createColorPaletteHeaderEl(),
			panelsEl,
			this.createColorPaletteTabsEl(panelIds),
		);

		activeDocument.body.appendChild(paletteEl);
		this.colorPaletteEl = paletteEl;
		this.syncPopoverOpenBodyClass();
		this.syncColorPaletteExpandedState();
		this.colorPaletteDisposers.push(
			this.addListener(activeDocument, "pointerdown", this.handleBrushPopoverDocumentPointerDown, true),
			this.addListener(activeDocument, "keydown", this.handleColorPaletteDocumentKeyDown, true),
		);
		this.syncColorPaletteSelection();
		this.syncColorPaletteTabControls();
		this.positionColorPalette();

		const paletteColor = this.getColorPaletteStrokeColor();
		const selectedSwatchEl = swatchEls.find((swatchEl) => colorsMatch(swatchEl.dataset.color ?? "", paletteColor));
		const focusEl = this.colorPaletteTab === "palettes"
			? selectedSwatchEl ?? swatchEls[0]
			: paletteEl.querySelector<HTMLElement>(".draw-in-canvas-color-wheel-disc-field")
				?? paletteEl.querySelector<HTMLElement>(".draw-in-canvas-color-palette-tab.is-active")
				?? selectedSwatchEl
				?? swatchEls[0];
		window.requestAnimationFrame(() => focusEl?.focus({preventScroll: true}));
	}

	private getColorPaletteTriggerEl(target: ColorPaletteTarget = this.colorPaletteTarget): HTMLElement | null {
		if (this.brushColorButtonEl?.isConnected && this.getBrushControlsTarget() === target) {
			return this.brushColorButtonEl;
		}

		return target === "brush" && this.toolbarButtonEl?.isConnected ? this.toolbarButtonEl : null;
	}

	private getColorPaletteAnchorEl(): HTMLElement | null {
		if (this.brushControlsEl?.isConnected && this.getBrushControlsTarget() === this.colorPaletteTarget) {
			return this.brushControlsEl;
		}

		return this.getColorPaletteTriggerEl();
	}

	private positionColorPalette(): void {
		const anchorEl = this.getColorPaletteAnchorEl();

		if (!this.colorPaletteEl || !anchorEl) {
			return;
		}

		this.positionBrushPopover(this.colorPaletteEl, anchorEl);
	}

	private openStrokeSettingsPalette(target: StrokeSettingsPaletteTarget = "brush"): void {
		if (target === "brush" && !this.isDrawingEnabled()) {
			this.enableDrawingMode();
		}

		if (target === "selection" && this.selectedStrokeIds.size === 0) {
			return;
		}

		if (this.strokeSettingsPaletteEl?.isConnected && this.strokeSettingsPaletteTarget !== target) {
			this.closeStrokeSettingsPalette();
		}

		this.strokeSettingsPaletteTarget = target;
		const triggerEl = this.getStrokeSettingsPaletteTriggerEl(target);

		if (!triggerEl) {
			this.strokeSettingsPaletteTarget = "brush";
			return;
		}

		this.closeColorPalette();
		this.strokeSettingsPaletteTriggerEl = triggerEl;

		if (this.strokeSettingsPaletteEl?.isConnected) {
			this.positionStrokeSettingsPalette();
			this.syncStrokeSettingsPaletteControls();
			this.syncStrokeSettingsPaletteExpandedState();
			this.syncPopoverOpenBodyClass();
			return;
		}

		this.closeStrokeSettingsPalette();
		this.strokeSettingsPaletteTarget = target;
		this.strokeSettingsPaletteTriggerEl = triggerEl;

		const paletteEl = activeDocument.createElement("div");
		paletteEl.classList.add("draw-in-canvas-stroke-settings-palette");
		paletteEl.setAttribute("role", "dialog");

		const paletteLabelEl = activeDocument.createElement("span");
		paletteLabelEl.id = createStrokeId();
		paletteLabelEl.classList.add("draw-in-canvas-visually-hidden");
		paletteLabelEl.textContent = target === "selection" ? "Selected stroke settings" : "Stroke and handwriting settings";
		paletteEl.setAttribute("aria-labelledby", paletteLabelEl.id);
		paletteEl.appendChild(paletteLabelEl);
		paletteEl.appendChild(this.createStrokeSettingsControlEl());

		activeDocument.body.appendChild(paletteEl);
		this.strokeSettingsPaletteEl = paletteEl;
		this.syncPopoverOpenBodyClass();
		this.positionStrokeSettingsPalette();
		this.syncStrokeSettingsPaletteExpandedState();
		this.strokeSettingsPaletteDisposers.push(
			this.addListener(activeDocument, "pointerdown", this.handleBrushPopoverDocumentPointerDown, true),
			this.addListener(activeDocument, "keydown", this.handleStrokeSettingsPaletteDocumentKeyDown, true),
		);
		this.syncStrokeSettingsPaletteControls();

		const firstControlEl = paletteEl.querySelector<HTMLElement>("input, button");
		window.requestAnimationFrame(() => firstControlEl?.focus({preventScroll: true}));
	}

	private getStrokeSettingsPaletteTriggerEl(target: StrokeSettingsPaletteTarget = this.strokeSettingsPaletteTarget): HTMLElement | null {
		if (this.brushSettingsButtonEl?.isConnected && this.getBrushControlsTarget() === target) {
			return this.brushSettingsButtonEl;
		}

		return null;
	}

	private getStrokeSettingsPaletteAnchorEl(): HTMLElement | null {
		if (this.brushControlsEl?.isConnected && this.getBrushControlsTarget() === this.strokeSettingsPaletteTarget) {
			return this.brushControlsEl;
		}

		return this.getStrokeSettingsPaletteTriggerEl();
	}

	private positionStrokeSettingsPalette(): void {
		const anchorEl = this.getStrokeSettingsPaletteAnchorEl();

		if (!this.strokeSettingsPaletteEl || !anchorEl) {
			return;
		}

		this.positionBrushPopover(this.strokeSettingsPaletteEl, anchorEl);
	}

	private positionBrushPopover(popoverEl: HTMLElement, anchorEl: HTMLElement): void {
		const anchorRect = anchorEl.getBoundingClientRect();
		const popoverRect = popoverEl.getBoundingClientRect();
		const viewportMargin = 8;
		const gap = 8;
		const top = Math.max(
			viewportMargin,
			Math.min(anchorRect.top, window.innerHeight - popoverRect.height - viewportMargin),
		);

		if (this.brushControlsEl?.isConnected && anchorEl === this.brushControlsEl) {
			const left = Math.max(
				viewportMargin,
				Math.min(anchorRect.right + gap, window.innerWidth - popoverRect.width - viewportMargin),
			);

			popoverEl.setCssStyles({
				top: `${top}px`,
				left: `${left}px`,
				right: "auto",
			});
			return;
		}

		const right = Math.max(viewportMargin, window.innerWidth - anchorRect.left + gap);

		popoverEl.setCssStyles({
			top: `${top}px`,
			right: `${right}px`,
			left: "auto",
		});
	}

	private closeBrushPopovers(): void {
		this.closeColorPalette();
		this.closeStrokeSettingsPalette();
	}

	private closeColorPalette(): void {
		this.commitPendingSelectedStrokeRecolor();
		this.closeBrushPreview();
		for (const dispose of this.colorPaletteDisposers.splice(0)) {
			dispose();
		}

		this.colorPaletteEl?.remove();
		this.colorPaletteEl = null;
		this.colorPaletteTriggerEl = null;
		this.colorPaletteTarget = "brush";
		this.syncPopoverOpenBodyClass();
		this.syncColorPaletteExpandedState();
	}

	private closeStrokeSettingsPalette(): void {
		this.commitPendingSelectedStrokeStyleChanges();
		this.closeBrushPreview();
		for (const dispose of this.strokeSettingsPaletteDisposers.splice(0)) {
			dispose();
		}

		this.strokeSettingsPaletteEl?.remove();
		this.strokeSettingsPaletteEl = null;
		this.strokeSettingsPaletteTriggerEl = null;
		this.strokeSettingsPaletteTarget = "brush";
		this.syncPopoverOpenBodyClass();
		this.syncStrokeSettingsPaletteExpandedState();
	}

	private syncPopoverOpenBodyClass(): void {
		activeDocument.body.classList.toggle(
			BRUSH_POPOVER_OPEN_BODY_CLASS,
			(this.colorPaletteEl?.isConnected ?? false) || (this.strokeSettingsPaletteEl?.isConnected ?? false),
		);
	}

	private syncColorPaletteExpandedState(): void {
		const isOpen = this.colorPaletteEl?.isConnected ?? false;
		const isBrushColorOpen = isOpen && this.colorPaletteTarget === "brush";
		const brushControlsTarget = this.getBrushControlsTarget();
		const isBrushControlColorOpen = isOpen && this.colorPaletteTarget === brushControlsTarget;

		this.toolbarButtonEl?.setAttribute("aria-expanded", isBrushColorOpen.toString());
		this.brushColorButtonEl?.setAttribute("aria-expanded", isBrushControlColorOpen.toString());
		this.brushColorButtonEl?.setAttribute("aria-label", getStrokeColorButtonLabel(brushControlsTarget, isBrushControlColorOpen));
	}

	private syncStrokeSettingsPaletteExpandedState(): void {
		const isOpen = this.strokeSettingsPaletteEl?.isConnected ?? false;
		const brushControlsTarget = this.getBrushControlsTarget();
		const isBrushControlSettingsOpen = isOpen && this.strokeSettingsPaletteTarget === brushControlsTarget;

		this.brushSettingsButtonEl?.setAttribute("aria-expanded", isBrushControlSettingsOpen.toString());
		this.brushSettingsButtonEl?.setAttribute("aria-label", getStrokeSettingsButtonLabel(brushControlsTarget, isBrushControlSettingsOpen));
	}

	private syncColorPaletteSelection(): void {
		const swatchEls = this.colorPaletteEl?.querySelectorAll<HTMLElement>(".draw-in-canvas-preset-color-swatch, .draw-in-canvas-history-color-swatch") ?? [];
		const paletteColor = this.getColorPaletteStrokeColor();

		for (const swatchEl of Array.from(swatchEls)) {
			const isSelected = colorsMatch(swatchEl.dataset.color ?? "", paletteColor);
			swatchEl.classList.toggle("is-selected", isSelected);
			swatchEl.setAttribute("aria-pressed", isSelected.toString());
		}

		this.syncCustomColorControls();
		this.syncColorWheelControls();
		this.syncHslSliderControls();
		this.syncColorPaletteHeader();
	}

	private recordColorHistory(color: string): void {
		this.commitPendingSelectedStrokeRecolor();
		const historyColor = normalizeHexColor(color);

		if (!historyColor) {
			return;
		}

		const nextHistory = [
			historyColor,
			...this.drawingData.colorHistory.filter((previousColor) => !colorsMatch(previousColor, historyColor)),
		].slice(0, COLOR_HISTORY_LIMIT);
		const didChange = nextHistory.length !== this.drawingData.colorHistory.length
			|| nextHistory.some((nextColor, index) => !colorsMatch(nextColor, this.drawingData.colorHistory[index] ?? ""));

		if (!didChange) {
			return;
		}

		this.drawingData.colorHistory = nextHistory;
		this.renderColorHistorySwatches();
		this.scheduleSave();
	}

	private renderColorHistorySwatches(): void {
		const swatchesEl = this.colorPaletteEl?.querySelector<HTMLElement>(".draw-in-canvas-color-history-swatches");

		if (!swatchesEl) {
			return;
		}

		this.populateColorHistorySwatches(swatchesEl);
	}

	private populateColorHistorySwatches(swatchesEl: HTMLElement): void {
		const colors = this.drawingData.colorHistory.slice(0, COLOR_HISTORY_LIMIT);
		swatchesEl.replaceChildren();
		swatchesEl.classList.toggle("is-empty", colors.length === 0);
		swatchesEl.setAttribute("aria-label", colors.length === 0 ? "Color history, empty" : "Color history");

		if (colors.length === 0) {
			const emptyEl = activeDocument.createElement("span");
			emptyEl.classList.add("draw-in-canvas-color-history-empty");
			emptyEl.textContent = "No colors yet";
			swatchesEl.appendChild(emptyEl);
			return;
		}

		for (const [index, color] of colors.entries()) {
			const swatchEl = activeDocument.createElement("button");
			swatchEl.type = "button";
			swatchEl.classList.add("draw-in-canvas-color-disc-palette-swatch", "draw-in-canvas-history-color-swatch");
			swatchEl.dataset.color = color;
			swatchEl.setAttribute("aria-label", `Use history color ${index + 1} ${formatHexColor(color)} stroke color`);
			swatchEl.setCssProps({"--draw-in-canvas-swatch-color": color});

			const isSelected = colorsMatch(color, this.getColorPaletteStrokeColor());
			swatchEl.classList.toggle("is-selected", isSelected);
			swatchEl.setAttribute("aria-pressed", isSelected.toString());
			swatchesEl.appendChild(swatchEl);
		}
	}

	private syncStrokeSettingsPaletteControls(): void {
		const paletteEl = this.strokeSettingsPaletteEl;
		const style = this.getStrokeSettingsPaletteStyle();

		if (!style) {
			return;
		}

		const handwritingToggleEl = paletteEl?.querySelector<HTMLInputElement>(".draw-in-canvas-handwriting-toggle-input");
		const handwritingControlsEl = paletteEl?.querySelector<HTMLElement>(".draw-in-canvas-freehand-controls");

		if (handwritingToggleEl) {
			handwritingToggleEl.checked = style.handwriting.enabled;
		}

		handwritingControlsEl?.classList.toggle("is-disabled", !style.handwriting.enabled);
		handwritingControlsEl?.setAttribute("aria-disabled", (!style.handwriting.enabled).toString());

		this.syncPaletteSlider(
			paletteEl,
			".draw-in-canvas-stroke-width-slider-control",
			".draw-in-canvas-stroke-width-slider-value",
			normalizeStrokeWidth(style.width),
			formatStrokeWidth,
		);
		this.syncPaletteSlider(
			paletteEl,
			".draw-in-canvas-stroke-hardness-slider",
			".draw-in-canvas-stroke-hardness-value",
			normalizeStrokeHardness(style.hardness),
			formatStrokeHardness,
		);
		this.syncPaletteSlider(
			paletteEl,
			".draw-in-canvas-stroke-opacity-slider",
			".draw-in-canvas-stroke-opacity-value",
			normalizeStrokeOpacity(style.opacity),
			formatStrokeOpacity,
		);

		for (const setting of getFreehandSliderSettingKeys()) {
			const value = getStrokeHandwritingSliderValue(style.handwriting, setting);
			const selector = `[data-freehand-setting="${setting}"]`;

			this.syncPaletteSlider(
				paletteEl,
				selector,
				`[data-freehand-value="${setting}"]`,
				value,
				(valueToFormat) => formatFreehandSliderValue(setting, valueToFormat),
			);

			const sliderEl = paletteEl?.querySelector<HTMLInputElement>(selector);

			if (sliderEl) {
				sliderEl.disabled = !style.handwriting.enabled;
			}
		}
	}

	private syncPaletteSlider(
		paletteEl: HTMLElement | null,
		sliderSelector: string,
		valueSelector: string,
		value: number,
		formatValue: (value: number) => string,
	): void {
		const sliderEl = paletteEl?.querySelector<HTMLInputElement>(sliderSelector);
		const valueEl = paletteEl?.querySelector<HTMLElement>(valueSelector);

		if (sliderEl) {
			sliderEl.value = value.toString();
		}

		if (valueEl) {
			valueEl.textContent = formatValue(value);
		}
	}

	private syncCustomColorControls(): void {
		this.updateCustomColorFromStrokeColor();
		const paletteColor = this.getColorPaletteStrokeColor();

		const hexInputEl = this.colorPaletteEl?.querySelector<HTMLInputElement>(".draw-in-canvas-custom-color-hex-input");
		const colorPickerEl = this.colorPaletteEl?.querySelector<HTMLInputElement>(".draw-in-canvas-native-color-picker");
		const colorPickerSwatchEl = this.colorPaletteEl?.querySelector<HTMLElement>(".draw-in-canvas-color-picker-swatch");
		const shadeEls = this.colorPaletteEl?.querySelectorAll<HTMLButtonElement>(".draw-in-canvas-custom-color-shade") ?? [];

		if (hexInputEl && activeDocument.activeElement !== hexInputEl) {
			hexInputEl.value = formatHexColor(this.customColorHex);
			setHexInputValidity(hexInputEl, true);
		}

		if (colorPickerEl) {
			colorPickerEl.value = this.customColorHex;
		}

		if (colorPickerSwatchEl) {
			colorPickerSwatchEl.setCssProps({"--draw-in-canvas-swatch-color": this.customColorHex});
			colorPickerSwatchEl.classList.toggle("is-selected", colorsMatch(this.customColorHex, paletteColor));
		}

		const shades = getCustomColorShades(this.customColorHex);

		for (const shadeEl of Array.from(shadeEls)) {
			const shadeIndex = Number(shadeEl.dataset.shadeIndex);
			const shade = shades[shadeIndex];

			if (!shade) {
				continue;
			}

			shadeEl.dataset.color = shade.value;
			shadeEl.setAttribute("aria-label", `Use ${shade.name.toLowerCase()} ${formatHexColor(shade.value)} stroke color`);
			shadeEl.setCssProps({"--draw-in-canvas-custom-shade-color": shade.value});
			const isSelected = colorsMatch(shade.value, paletteColor);
			shadeEl.classList.toggle("is-selected", isSelected);
			shadeEl.setAttribute("aria-pressed", isSelected.toString());
		}
	}

	private syncColorWheelControls(): void {
		const wheelEl = this.colorPaletteEl?.querySelector<HTMLElement>(".draw-in-canvas-color-disc-picker");

		if (!wheelEl) {
			return;
		}

		const hueColor = hsvToHex({h: this.colorWheelHsv.h, s: 1, v: 1});
		const selectedColor = normalizeHexColor(this.customColorHex) ?? hsvToHex(this.colorWheelHsv);
		const huePosition = getColorWheelHuePosition(this.colorWheelHsv.h);
		const hueValue = Math.round(this.colorWheelHsv.h);
		const saturationValue = Math.round(this.colorWheelHsv.s * 100);
		const brightnessValue = Math.round(this.colorWheelHsv.v * 100);
		const hueControlEl = wheelEl.querySelector<HTMLElement>("[data-color-wheel-control=\"hue\"]");
		const discControlEl = wheelEl.querySelector<HTMLElement>("[data-color-wheel-control=\"disc\"]");
		const discThumbPosition = getColorWheelDiscThumbPosition(this.colorWheelHsv, discControlEl);

		wheelEl.setCssProps({
			"--draw-in-canvas-color-wheel-hue-color": hueColor,
			"--draw-in-canvas-color-wheel-selected-color": selectedColor,
			"--draw-in-canvas-color-wheel-hue-x": `${huePosition.x}%`,
			"--draw-in-canvas-color-wheel-hue-y": `${huePosition.y}%`,
			"--draw-in-canvas-color-wheel-disc-x": `${discThumbPosition.x}%`,
			"--draw-in-canvas-color-wheel-disc-y": `${discThumbPosition.y}%`,
		});

		if (hueControlEl) {
			hueControlEl.setAttribute("aria-valuenow", hueValue.toString());
			hueControlEl.setAttribute("aria-valuetext", `${hueValue}° hue`);
		}

		if (discControlEl) {
			discControlEl.setAttribute("aria-valuenow", saturationValue.toString());
			discControlEl.setAttribute("aria-valuetext", `Saturation ${saturationValue}%, brightness ${brightnessValue}%`);
		}
	}

	private syncHslSliderControls(): void {
		this.syncColorValueModeControls();

		const sliderEls = this.colorPaletteEl?.querySelectorAll<HTMLInputElement>(".draw-in-canvas-hsl-slider") ?? [];
		const inputText = this.getColorValueInputText();
		const hslInputEl = this.colorPaletteEl?.querySelector<HTMLInputElement>(".draw-in-canvas-hsl-value-input");

		if (hslInputEl && (activeDocument.activeElement !== hslInputEl || hslInputEl.readOnly)) {
			hslInputEl.value = inputText;
			setHslInputValidity(hslInputEl, true);
		}

		for (const sliderEl of Array.from(sliderEls)) {
			const setting = getColorValueSliderConfig(this.colorValueMode, sliderEl.dataset.colorValueSlider);

			if (!setting) {
				continue;
			}

			const value = this.getColorValueSliderValue(setting.id);
			const valueText = formatColorValueSliderValue(this.colorValueMode, setting.id, value);
			const valueEl = sliderEl.closest<HTMLElement>(".draw-in-canvas-hsl-slider-control")?.querySelector<HTMLElement>("output");

			sliderEl.value = value.toString();
			sliderEl.setAttribute("aria-valuenow", value.toString());
			sliderEl.setAttribute("aria-valuetext", getColorValueSliderAriaValue(this.colorValueMode, setting.id, value));
			sliderEl.setCssProps(this.getColorValueSliderCssProps(setting.id));

			if (valueEl) {
				valueEl.textContent = valueText;
			}
		}
	}

	private syncColorValueModeControls(): void {
		const modeConfig = getColorValueModeConfig(this.colorValueMode);
		const modeButtonEls = this.colorPaletteEl?.querySelectorAll<HTMLButtonElement>("[data-color-value-mode]") ?? [];
		const inputEl = this.colorPaletteEl?.querySelector<HTMLInputElement>(".draw-in-canvas-hsl-value-input");
		const sliderEls = this.colorPaletteEl?.querySelectorAll<HTMLInputElement>(".draw-in-canvas-hsl-slider") ?? [];
		const sliderSettings = getColorValueSliderConfigs(this.colorValueMode);

		for (const buttonEl of Array.from(modeButtonEls)) {
			const isActive = buttonEl.dataset.colorValueMode === this.colorValueMode;
			buttonEl.classList.toggle("is-active", isActive);
			buttonEl.setAttribute("aria-pressed", isActive.toString());
		}

		if (inputEl) {
			inputEl.placeholder = modeConfig.placeholder;
			inputEl.maxLength = modeConfig.maxLength;
			inputEl.setAttribute("aria-label", modeConfig.ariaLabel);
		}

		for (const [index, sliderEl] of Array.from(sliderEls).entries()) {
			const setting = sliderSettings[index];

			if (!setting) {
				continue;
			}

			sliderEl.min = setting.min.toString();
			sliderEl.max = setting.max.toString();
			sliderEl.step = setting.step.toString();
			sliderEl.dataset.colorValueSlider = setting.id;
			sliderEl.setAttribute("aria-label", setting.ariaLabel);

			const controlEl = sliderEl.closest<HTMLElement>(".draw-in-canvas-hsl-slider-control");
			const labelEl = controlEl?.querySelector<HTMLLabelElement>("label");
			const valueEl = controlEl?.querySelector<HTMLElement>("output");

			if (labelEl) {
				labelEl.textContent = setting.label;
			}

			if (valueEl) {
				valueEl.setAttribute("data-color-value-value", setting.id);
			}
		}
	}

	private getColorValueInputText(): string {
		switch (this.colorValueMode) {
			case "hsl":
				return formatHslColor(this.colorValueHsl);

			case "lab":
				return formatLabColor(this.colorValueLab);

			default:
				return formatColorValueInput(this.colorValueMode, this.customColorHex, this.colorWheelHsv.h);
		}
	}

	private getColorValueSliderValue(setting: string): number {
		switch (this.colorValueMode) {
			case "hsl": {
				const hslSetting = getHslSliderSetting(setting);
				return hslSetting ? getHslSliderValue(hslSetting, this.colorValueHsl) : HSL_PERCENT_MIN;
			}

			case "lab":
				return getLabSliderValue(setting, this.colorValueLab);

			default:
				return getColorValueSliderValue(this.colorValueMode, setting, this.customColorHex, this.colorWheelHsv.h);
		}
	}

	private getColorValueSliderCssProps(setting: string): Record<string, string> {
		switch (this.colorValueMode) {
			case "hsl":
				return getHslSliderCssProps(setting, this.colorValueHsl);

			case "lab":
				return getLabSliderCssProps(setting, this.colorValueLab);

			default:
				return getColorValueSliderCssProps(this.colorValueMode, setting, this.customColorHex, this.colorWheelHsv.h);
		}
	}

	private syncColorValueHslFromHex(hexColor: string, fallbackHue = this.colorWheelHsv.h): void {
		const normalizedHexColor = normalizeHexColor(hexColor);

		if (!normalizedHexColor || normalizedHexColor === this.preserveHslColorValueForHex) {
			return;
		}

		this.colorValueHsl = getColorWheelHsl(normalizedHexColor, fallbackHue);
		this.preserveHslColorValueForHex = null;
	}

	private syncColorValueLabFromHex(hexColor: string): void {
		const normalizedHexColor = normalizeHexColor(hexColor);

		if (!normalizedHexColor || normalizedHexColor === this.preserveLabColorValueForHex) {
			return;
		}

		this.colorValueLab = getColorValueLab(normalizedHexColor);
		this.preserveLabColorValueForHex = null;
	}

	private syncColorPaletteHeader(): void {
		const previewEls = this.colorPaletteEl?.querySelectorAll<HTMLElement>(".draw-in-canvas-current-color-preview") ?? [];
		const labelEls = this.colorPaletteEl?.querySelectorAll<HTMLElement>(".draw-in-canvas-current-color-label") ?? [];
		const paletteColor = this.getColorPaletteStrokeColor();
		const colorLabel = normalizeHexColor(paletteColor)?.toUpperCase() ?? paletteColor;

		for (const previewEl of Array.from(previewEls)) {
			previewEl.setCssProps({"--draw-in-canvas-current-color": paletteColor});
		}

		for (const labelEl of Array.from(labelEls)) {
			if (labelEl.instanceOf(HTMLInputElement)) {
				if (activeDocument.activeElement !== labelEl || labelEl.readOnly) {
					labelEl.value = colorLabel;
					setHexInputValidity(labelEl, true);
				}

				continue;
			}

			labelEl.textContent = colorLabel;
		}
	}

	private syncColorPaletteTabControls(): void {
		const paletteEl = this.colorPaletteEl;

		if (!paletteEl) {
			return;
		}

		const tabEls = paletteEl.querySelectorAll<HTMLElement>(".draw-in-canvas-color-palette-tab");
		const panelEls = paletteEl.querySelectorAll<HTMLElement>(".draw-in-canvas-color-palette-panel");

		for (const tabEl of Array.from(tabEls)) {
			const tab = getColorPaletteTab(tabEl.dataset.colorPaletteTab);
			const isSelected = tab === this.colorPaletteTab;
			tabEl.classList.toggle("is-active", isSelected);
			tabEl.tabIndex = isSelected ? 0 : -1;
			tabEl.setAttribute("aria-selected", isSelected.toString());
		}

		for (const panelEl of Array.from(panelEls)) {
			const tab = getColorPaletteTab(panelEl.dataset.colorPalettePanel);
			const isSelected = tab === this.colorPaletteTab;
			panelEl.hidden = !isSelected;
			panelEl.classList.toggle("is-active", isSelected);
			panelEl.setAttribute("aria-hidden", (!isSelected).toString());
		}
	}

	private updateCustomColorFromStrokeColor(): void {
		const strokeColorHex = normalizeHexColor(this.getColorPaletteStrokeColor());

		if (strokeColorHex) {
			this.customColorHex = strokeColorHex;
			this.colorWheelHsv = getColorWheelHsv(strokeColorHex, this.colorWheelHsv.h);
			this.syncColorValueHslFromHex(strokeColorHex, this.colorWheelHsv.h);
			this.syncColorValueLabFromHex(strokeColorHex);
		}
	}

	private setColorWheelHsv(color: HsvColor): void {
		const nextColor = normalizeHsvColor(color);
		const hexColor = hsvToHex(nextColor);

		this.colorWheelHsv = nextColor;
		this.customColorHex = hexColor;
		this.syncColorValueHslFromHex(hexColor, nextColor.h);
		this.syncColorValueLabFromHex(hexColor);
		this.setStrokeColor(hexColor);
		this.syncColorWheelControls();
		this.syncHslSliderControls();
		this.syncColorPaletteHeader();
	}

	private setHslColor(color: HslColor): void {
		const nextColor = normalizeHslColor(color);
		this.setColorValueHex(hslToHex(nextColor), nextColor.h, undefined, nextColor);
	}

	private setColorValueSliderValue(setting: string, value: number): void {
		if (this.colorValueMode === "hsl") {
			const hslSetting = getHslSliderSetting(setting);

			if (!hslSetting) {
				return;
			}

			const nextHslColor = getHslColorWithSliderValue(this.colorValueHsl, hslSetting, value);
			this.setColorValueHex(hslToHex(nextHslColor), nextHslColor.h, undefined, nextHslColor);
			return;
		}

		if (this.colorValueMode === "lab") {
			const nextLabColor = getLabColorWithSliderValue(this.colorValueLab, setting, value);

			if (!nextLabColor) {
				return;
			}

			this.setColorValueHex(labToHex(nextLabColor), this.colorWheelHsv.h, nextLabColor);
			return;
		}

		const nextColor = getColorValueWithSliderValue(this.colorValueMode, setting, value, this.customColorHex, this.colorWheelHsv.h);

		if (!nextColor) {
			return;
		}

		this.setColorValueHex(nextColor.hexColor, nextColor.fallbackHue, nextColor.labColor, nextColor.hslColor);
	}

	private setColorValueHex(hexColor: string, fallbackHue = this.colorWheelHsv.h, sourceLabColor?: LabColor, sourceHslColor?: HslColor): void {
		const normalizedHexColor = normalizeHexColor(hexColor);

		if (!normalizedHexColor) {
			return;
		}

		if (sourceHslColor) {
			this.colorValueHsl = normalizeHslColor(sourceHslColor);
			this.preserveHslColorValueForHex = normalizedHexColor;
		} else {
			this.preserveHslColorValueForHex = null;
			this.syncColorValueHslFromHex(normalizedHexColor, fallbackHue);
		}

		if (sourceLabColor) {
			this.colorValueLab = normalizeLabColor(sourceLabColor);
			this.preserveLabColorValueForHex = normalizedHexColor;
		} else {
			this.preserveLabColorValueForHex = null;
			this.syncColorValueLabFromHex(normalizedHexColor);
		}

		this.colorWheelHsv = getColorWheelHsv(normalizedHexColor, fallbackHue);
		this.customColorHex = normalizedHexColor;
		this.setStrokeColor(normalizedHexColor);
		this.syncColorWheelControls();
		this.syncHslSliderControls();
		this.syncColorPaletteHeader();
	}

	private setStrokeColor(color: string): void {
		const hexColor = normalizeHexColor(color);

		if (hexColor) {
			this.customColorHex = hexColor;
			this.colorWheelHsv = getColorWheelHsv(hexColor, this.colorWheelHsv.h);
			this.syncColorValueHslFromHex(hexColor, this.colorWheelHsv.h);
			this.syncColorValueLabFromHex(hexColor);
		}

		if (this.colorPaletteTarget === "selection" && this.selectedStrokeIds.size > 0) {
			this.recolorSelectedStrokes(color);
		}

		if (colorsMatch(color, this.settings.strokeColor)) {
			this.syncColorWheelControls();
			this.syncHslSliderControls();
			this.syncColorPaletteHeader();
			this.syncBrushControls();
			return;
		}

		this.settings = {...this.settings, strokeColor: color};
		this.requestSetStrokeColor(color);
		this.syncToolbarButton();
		this.syncColorPaletteSelection();
		this.syncBrushControls();
	}

	private getColorPaletteStrokeColor(): string {
		return this.getStrokeColorForTarget(this.colorPaletteTarget);
	}

	private getStrokeColorForTarget(target: ColorPaletteTarget): string {
		if (target === "selection") {
			return this.getSelectedStrokePaletteColor() ?? this.settings.strokeColor;
		}

		return this.settings.strokeColor;
	}

	private getSelectedStrokePaletteColor(): string | null {
		for (const strokeId of this.selectedStrokeIds) {
			const stroke = this.findStroke(strokeId);

			if (stroke) {
				return stroke.color;
			}
		}

		return null;
	}

	private getBrushControlsStyle(): CanvasStrokeStyle {
		return this.getStrokeSettingsStyleForTarget(this.getBrushControlsTarget()) ?? this.getDefaultStrokeStyle();
	}

	private getStrokeSettingsPaletteStyle(): CanvasStrokeStyle | null {
		return this.getStrokeSettingsStyleForTarget(this.strokeSettingsPaletteTarget);
	}

	private getStrokeSettingsStyleForTarget(target: StrokeSettingsPaletteTarget): CanvasStrokeStyle | null {
		if (target === "selection") {
			return this.getSelectedStrokeStyle();
		}

		return this.getDefaultStrokeStyle();
	}

	private getDefaultStrokeStyle(): CanvasStrokeStyle {
		return {
			width: this.settings.strokeWidth,
			hardness: this.settings.strokeHardness,
			opacity: this.settings.strokeOpacity,
			handwriting: createStrokeHandwriting(this.settings),
		};
	}

	private getSelectedStrokeStyle(): CanvasStrokeStyle | null {
		for (const strokeId of this.selectedStrokeIds) {
			const stroke = this.findStroke(strokeId);

			if (stroke) {
				return getStrokeStyle(stroke);
			}
		}

		return null;
	}

	private recolorSelectedStrokes(color: string): void {
		const strokeIds = Array.from(this.selectedStrokeIds);

		if (strokeIds.length === 0) {
			return;
		}

		const changesByStrokeId = new Map<string, StrokeColorChange>();

		for (const change of this.pendingSelectedStrokeRecolorChanges ?? []) {
			changesByStrokeId.set(change.strokeId, {...change});
		}

		let didApplyColor = false;

		for (const strokeId of strokeIds) {
			const stroke = this.findStroke(strokeId);

			if (!stroke) {
				continue;
			}

			const existingChange = changesByStrokeId.get(strokeId);

			if (!existingChange && colorsMatch(stroke.color, color)) {
				continue;
			}

			changesByStrokeId.set(strokeId, {
				strokeId,
				previousColor: existingChange?.previousColor ?? stroke.color,
				nextColor: color,
			});

			if (!colorsMatch(stroke.color, color)) {
				stroke.color = color;
				this.updateStrokePaintAttributes(stroke);
				didApplyColor = true;
			}
		}

		this.pendingSelectedStrokeRecolorChanges = Array.from(changesByStrokeId.values())
			.filter((change) => !colorsMatch(change.previousColor, change.nextColor));

		if (!didApplyColor && this.pendingSelectedStrokeRecolorChanges.length === 0) {
			return;
		}

		this.syncBrushControls();
		this.scheduleSave();
	}

	private commitPendingSelectedStrokeRecolor(): void {
		const changes = this.pendingSelectedStrokeRecolorChanges
			?.filter((change) => !colorsMatch(change.previousColor, change.nextColor))
			?? [];
		this.pendingSelectedStrokeRecolorChanges = null;

		if (changes.length > 0) {
			this.pushHistory({
				type: "recolor-strokes",
				changes,
			});
			this.scheduleSave();
		}

		this.commitPendingSelectedStrokeStyleChanges();
	}

	private commitPendingSelectedStrokeStyleChanges(): void {
		const changes = this.pendingSelectedStrokeStyleChanges
			?.filter((change) => !areStrokeStylesEqual(change.previousStyle, change.nextStyle))
			?? [];
		this.pendingSelectedStrokeStyleChanges = null;

		if (changes.length === 0) {
			return;
		}

		this.pushHistory({
			type: "restyle-strokes",
			changes,
		});
		this.scheduleSave();
	}


	private createColorPaletteHeaderEl(): HTMLElement {
		const headerEl = activeDocument.createElement("div");
		headerEl.classList.add("draw-in-canvas-color-palette-header");

		const titleEl = activeDocument.createElement("div");
		titleEl.classList.add("draw-in-canvas-color-palette-title");
		titleEl.textContent = "Colors";

		const currentColorEl = activeDocument.createElement("div");
		currentColorEl.classList.add("draw-in-canvas-current-color");
		currentColorEl.setAttribute("aria-label", "Current stroke color");

		const previewEl = activeDocument.createElement("span");
		previewEl.classList.add("draw-in-canvas-current-color-preview");
		previewEl.setCssProps({"--draw-in-canvas-current-color": this.settings.strokeColor});

		const labelEl = activeDocument.createElement("input");
		labelEl.classList.add("draw-in-canvas-current-color-label");
		labelEl.type = "text";
		labelEl.inputMode = "text";
		labelEl.maxLength = 7;
		labelEl.pattern = "#?[0-9A-Fa-f]{6}";
		labelEl.spellcheck = false;
		labelEl.readOnly = true;
		labelEl.value = normalizeHexColor(this.settings.strokeColor)?.toUpperCase() ?? this.settings.strokeColor;
		labelEl.title = "Click to copy; double-click to edit.";
		labelEl.setAttribute("aria-label", "Current hex stroke color. Click to copy; double-click or press enter to edit.");
		setHexInputValidity(labelEl, true);

		this.colorPaletteDisposers.push(
			this.addListener(labelEl, "pointerdown", this.handleCurrentColorHexPointerDown),
			this.addListener(labelEl, "click", this.handleCurrentColorHexClick),
			this.addListener(labelEl, "dblclick", this.handleCurrentColorHexDoubleClick),
			this.addListener(labelEl, "focus", this.handleCurrentColorHexFocus),
			this.addListener(labelEl, "input", this.handleCurrentColorHexInput),
			this.addListener(labelEl, "change", this.handleCurrentColorHexChange),
			this.addListener(labelEl, "blur", this.handleCurrentColorHexChange),
			this.addListener(labelEl, "keydown", this.handleCurrentColorHexKeyDown),
		);

		const valuesEl = activeDocument.createElement("div");
		valuesEl.classList.add("draw-in-canvas-current-color-values");
		valuesEl.append(labelEl, this.createColorValueInputEl());

		currentColorEl.append(previewEl, valuesEl);
		headerEl.append(titleEl, currentColorEl);
		return headerEl;
	}

	private createColorValueInputEl(): HTMLInputElement {
		const modeConfig = getColorValueModeConfig(this.colorValueMode);
		const inputEl = activeDocument.createElement("input");
		inputEl.classList.add("draw-in-canvas-hsl-value-input", "draw-in-canvas-current-color-value-input");
		inputEl.type = "text";
		inputEl.inputMode = "text";
		inputEl.maxLength = modeConfig.maxLength;
		inputEl.placeholder = modeConfig.placeholder;
		inputEl.spellcheck = false;
		inputEl.readOnly = true;
		inputEl.value = this.getColorValueInputText();
		inputEl.title = "Click to copy; double-click to edit.";
		inputEl.setAttribute("aria-label", modeConfig.ariaLabel);
		setHslInputValidity(inputEl, true);

		this.colorPaletteDisposers.push(
			this.addListener(inputEl, "pointerdown", this.handleCurrentColorHslPointerDown),
			this.addListener(inputEl, "click", this.handleCurrentColorHslClick),
			this.addListener(inputEl, "dblclick", this.handleCurrentColorHslDoubleClick),
			this.addListener(inputEl, "focus", this.handleCurrentColorHslFocus),
			this.addListener(inputEl, "input", this.handleCurrentColorHslInput),
			this.addListener(inputEl, "change", this.handleCurrentColorHslChange),
			this.addListener(inputEl, "blur", this.handleCurrentColorHslChange),
			this.addListener(inputEl, "keydown", this.handleCurrentColorHslKeyDown),
		);

		return inputEl;
	}

	private createColorDiscPanelEl(panelId: string): HTMLElement {
		const panelEl = activeDocument.createElement("div");
		panelEl.id = panelId;
		panelEl.classList.add("draw-in-canvas-color-palette-panel", "draw-in-canvas-color-disc-panel");
		panelEl.dataset.colorPalettePanel = "disc";
		panelEl.setAttribute("role", "tabpanel");

		const wheelEl = activeDocument.createElement("div");
		wheelEl.classList.add("draw-in-canvas-color-disc-picker");
		wheelEl.setAttribute("aria-label", "Color disc");

		const hueControlEl = activeDocument.createElement("div");
		hueControlEl.classList.add("draw-in-canvas-color-wheel-hue-control");
		hueControlEl.dataset.colorWheelControl = "hue";
		hueControlEl.tabIndex = 0;
		hueControlEl.setAttribute("role", "slider");
		hueControlEl.setAttribute("aria-label", "Stroke color hue");
		hueControlEl.setAttribute("aria-valuemin", "0");
		hueControlEl.setAttribute("aria-valuemax", "360");

		const hueThumbEl = activeDocument.createElement("span");
		hueThumbEl.classList.add("draw-in-canvas-color-wheel-thumb", "draw-in-canvas-color-wheel-hue-thumb");
		hueThumbEl.setAttribute("aria-hidden", "true");
		hueControlEl.appendChild(hueThumbEl);

		const discControlEl = activeDocument.createElement("div");
		discControlEl.classList.add("draw-in-canvas-color-wheel-disc-field");
		discControlEl.dataset.colorWheelControl = "disc";
		discControlEl.tabIndex = 0;
		discControlEl.setAttribute("role", "slider");
		discControlEl.setAttribute("aria-label", "Stroke color saturation and brightness");
		discControlEl.setAttribute("aria-valuemin", "0");
		discControlEl.setAttribute("aria-valuemax", "100");

		const discThumbEl = activeDocument.createElement("span");
		discThumbEl.classList.add("draw-in-canvas-color-wheel-thumb", "draw-in-canvas-color-wheel-disc-thumb");
		discThumbEl.setAttribute("aria-hidden", "true");
		discControlEl.appendChild(discThumbEl);

		for (const controlEl of [hueControlEl, discControlEl]) {
			this.colorPaletteDisposers.push(
				this.addListener(controlEl, "pointerdown", this.handleColorWheelPointerDown),
				this.addListener(controlEl, "pointermove", this.handleColorWheelPointerMove),
				this.addListener(controlEl, "pointerup", this.handleColorWheelPointerUp),
				this.addListener(controlEl, "pointercancel", this.handleColorWheelPointerUp),
				this.addListener(controlEl, "keydown", this.handleColorWheelKeyDown),
			);
		}

		wheelEl.append(hueControlEl, discControlEl);
		panelEl.append(
			wheelEl,
			this.createCustomColorShadesEl("Selected color shades"),
			this.createHslSliderControlsEl(),
			this.createColorHistorySectionEl(),
			this.createColorDiscPaletteEl(),
		);
		return panelEl;
	}

	private createHslSliderControlsEl(): HTMLElement {
		const controlEl = activeDocument.createElement("div");
		controlEl.classList.add("draw-in-canvas-color-disc-palette", "draw-in-canvas-hsl-controls");

		const headerEl = activeDocument.createElement("div");
		headerEl.classList.add("draw-in-canvas-hsl-header");

		const modeGroupEl = activeDocument.createElement("div");
		modeGroupEl.classList.add("draw-in-canvas-color-mode-segmented");
		modeGroupEl.setAttribute("role", "group");
		modeGroupEl.setAttribute("aria-label", "Color model");

		for (const mode of COLOR_VALUE_MODES) {
			const buttonEl = activeDocument.createElement("button");
			const isActive = mode.id === this.colorValueMode;
			buttonEl.classList.add("draw-in-canvas-color-mode-button");
			buttonEl.type = "button";
			buttonEl.dataset.colorValueMode = mode.id;
			buttonEl.textContent = mode.label;
			buttonEl.title = `Show ${mode.label} color controls`;
			buttonEl.setAttribute("aria-pressed", isActive.toString());
			buttonEl.classList.toggle("is-active", isActive);
			modeGroupEl.appendChild(buttonEl);

			this.colorPaletteDisposers.push(
				this.addListener(buttonEl, "click", this.handleColorValueModeClick),
			);
		}

		headerEl.appendChild(modeGroupEl);

		const slidersEl = activeDocument.createElement("div");
		slidersEl.classList.add("draw-in-canvas-hsl-slider-list");

		for (const setting of getColorValueSliderConfigs(this.colorValueMode)) {
			slidersEl.appendChild(this.createHslSliderControlEl(setting));
		}

		controlEl.append(headerEl, slidersEl);
		return controlEl;
	}

	private createHslSliderControlEl(setting: ColorValueSliderConfig): HTMLElement {
		const inputId = createStrokeId();
		const value = this.getColorValueSliderValue(setting.id);
		const sliderEl = activeDocument.createElement("input");
		sliderEl.id = inputId;
		sliderEl.classList.add("draw-in-canvas-stroke-width-slider", "draw-in-canvas-hsl-slider");
		sliderEl.type = "range";
		sliderEl.min = setting.min.toString();
		sliderEl.max = setting.max.toString();
		sliderEl.step = setting.step.toString();
		sliderEl.value = value.toString();
		sliderEl.dataset.colorValueSlider = setting.id;
		sliderEl.setAttribute("aria-label", setting.ariaLabel);
		sliderEl.setAttribute("aria-valuetext", getColorValueSliderAriaValue(this.colorValueMode, setting.id, value));
		sliderEl.setCssProps(this.getColorValueSliderCssProps(setting.id));

		this.colorPaletteDisposers.push(
			this.addListener(sliderEl, "pointerdown", this.handleHslSliderPointerDown),
			this.addListener(sliderEl, "keydown", this.handleStrokeWidthSliderKeyDown),
			this.addListener(sliderEl, "input", this.handleHslSliderInput),
			this.addListener(sliderEl, "change", this.handleHslSliderChange),
		);

		const controlEl = createSliderControlEl(
			inputId,
			setting.label,
			"draw-in-canvas-stroke-width-value",
			formatColorValueSliderValue(this.colorValueMode, setting.id, value),
			sliderEl,
		);
		const valueEl = controlEl.querySelector("output");

		controlEl.classList.add("draw-in-canvas-hsl-slider-control");
		valueEl?.classList.add("draw-in-canvas-hsl-slider-value");
		valueEl?.setAttribute("data-color-value-value", setting.id);
		return controlEl;
	}

	private createColorHistorySectionEl(): HTMLElement {
		const historyEl = activeDocument.createElement("div");
		historyEl.classList.add("draw-in-canvas-color-disc-palette", "draw-in-canvas-color-history");

		const titleEl = activeDocument.createElement("div");
		titleEl.classList.add("draw-in-canvas-color-disc-palette-title");
		titleEl.textContent = "History";

		const swatchesEl = activeDocument.createElement("div");
		swatchesEl.classList.add("draw-in-canvas-color-disc-palette-swatches", "draw-in-canvas-color-history-swatches");

		this.colorPaletteDisposers.push(
			this.addListener(swatchesEl, "pointerdown", this.handleHistoryColorSwatchPointerDown),
			this.addListener(swatchesEl, "click", this.handleHistoryColorSwatchClick),
		);

		this.populateColorHistorySwatches(swatchesEl);
		historyEl.append(titleEl, swatchesEl);
		return historyEl;
	}

	private createColorDiscPaletteEl(): HTMLElement {
		const paletteEl = activeDocument.createElement("div");
		paletteEl.classList.add("draw-in-canvas-color-disc-palette");

		const titleEl = activeDocument.createElement("div");
		titleEl.classList.add("draw-in-canvas-color-disc-palette-title");
		titleEl.textContent = "Palette";

		const swatchesEl = activeDocument.createElement("div");
		swatchesEl.classList.add("draw-in-canvas-color-disc-palette-swatches");
		swatchesEl.setAttribute("aria-label", "Preset stroke colors");

		for (const color of PRESET_STROKE_COLORS) {
			const swatchEl = activeDocument.createElement("button");
			swatchEl.type = "button";
			swatchEl.classList.add("draw-in-canvas-color-disc-palette-swatch", "draw-in-canvas-preset-color-swatch");
			swatchEl.dataset.color = color.value;
			swatchEl.setAttribute("aria-label", `Use ${color.name.toLowerCase()} stroke color`);
			swatchEl.setCssProps({"--draw-in-canvas-swatch-color": color.value});

			this.colorPaletteDisposers.push(
				this.addListener(swatchEl, "pointerdown", this.handleColorSwatchPointerDown),
				this.addListener(swatchEl, "click", this.handlePresetColorSwatchClick),
			);

			swatchesEl.appendChild(swatchEl);
		}

		paletteEl.append(titleEl, swatchesEl);
		return paletteEl;
	}

	private createPresetPalettePanelEl(panelId: string, swatchEls: HTMLButtonElement[]): HTMLElement {
		const panelEl = activeDocument.createElement("div");
		panelEl.id = panelId;
		panelEl.classList.add("draw-in-canvas-color-palette-panel", "draw-in-canvas-presets-panel");
		panelEl.dataset.colorPalettePanel = "palettes";
		panelEl.setAttribute("role", "tabpanel");

		const swatchesEl = activeDocument.createElement("div");
		swatchesEl.classList.add("draw-in-canvas-color-palette-swatch-grid");
		swatchesEl.setAttribute("aria-label", "Preset stroke colors");

		for (const color of PRESET_STROKE_COLORS) {
			const swatchEl = activeDocument.createElement("button");
			swatchEl.type = "button";
			swatchEl.classList.add("draw-in-canvas-color-swatch", "draw-in-canvas-preset-color-swatch");
			swatchEl.dataset.color = color.value;
			swatchEl.setAttribute("aria-label", `Use ${color.name.toLowerCase()} stroke color`);
			swatchEl.setCssProps({"--draw-in-canvas-swatch-color": color.value});

			this.colorPaletteDisposers.push(
				this.addListener(swatchEl, "pointerdown", this.handleColorSwatchPointerDown),
				this.addListener(swatchEl, "click", this.handlePresetColorSwatchClick),
			);

			swatchesEl.appendChild(swatchEl);
			swatchEls.push(swatchEl);
		}

		panelEl.append(swatchesEl, this.createNativeColorPickerEl(), this.createCustomColorControlEl());
		return panelEl;
	}

	private createColorPaletteTabsEl(panelIds: Record<ColorPaletteTab, string>): HTMLElement {
		const tabsEl = activeDocument.createElement("div");
		tabsEl.classList.add("draw-in-canvas-color-palette-tabs");
		tabsEl.setAttribute("role", "tablist");
		tabsEl.setAttribute("aria-label", "Color picker views");

		for (const tab of COLOR_PALETTE_TABS) {
			const tabEl = activeDocument.createElement("button");
			tabEl.type = "button";
			tabEl.classList.add("draw-in-canvas-color-palette-tab");
			tabEl.dataset.colorPaletteTab = tab.id;
			tabEl.setAttribute("role", "tab");
			tabEl.setAttribute("aria-controls", panelIds[tab.id]);
			tabEl.textContent = tab.label;

			this.colorPaletteDisposers.push(
				this.addListener(tabEl, "click", this.handleColorPaletteTabClick),
				this.addListener(tabEl, "keydown", this.handleColorPaletteTabKeyDown),
			);

			tabsEl.appendChild(tabEl);
		}

		return tabsEl;
	}

	private createNativeColorPickerEl(): HTMLElement {
		const pickerLabelEl = activeDocument.createElement("label");
		pickerLabelEl.classList.add("draw-in-canvas-color-swatch", "draw-in-canvas-color-picker-swatch");
		pickerLabelEl.setAttribute("title", "Choose custom color");
		pickerLabelEl.setCssProps({"--draw-in-canvas-swatch-color": this.customColorHex});

		const pickerInputEl = activeDocument.createElement("input");
		pickerInputEl.classList.add("draw-in-canvas-native-color-picker");
		pickerInputEl.type = "color";
		pickerInputEl.value = this.customColorHex;
		pickerInputEl.setAttribute("aria-label", "Choose custom stroke color");

		const iconEl = activeDocument.createElement("span");
		iconEl.classList.add("draw-in-canvas-color-picker-icon");
		setIcon(iconEl, "palette");

		const hiddenTextEl = activeDocument.createElement("span");
		hiddenTextEl.classList.add("draw-in-canvas-visually-hidden");
		hiddenTextEl.textContent = "Choose custom stroke color";

		this.colorPaletteDisposers.push(
			this.addListener(pickerInputEl, "input", this.handleNativeColorPickerInput),
			this.addListener(pickerInputEl, "change", this.handleNativeColorPickerInput),
		);

		pickerLabelEl.append(pickerInputEl, iconEl, hiddenTextEl);
		return pickerLabelEl;
	}

	private createCustomColorShadesEl(ariaLabel: string): HTMLElement {
		const shadesEl = activeDocument.createElement("div");
		shadesEl.classList.add("draw-in-canvas-custom-color-shades");
		shadesEl.setAttribute("aria-label", ariaLabel);

		for (let index = 0; index < CUSTOM_COLOR_SHADE_COUNT; index++) {
			const shadeEl = activeDocument.createElement("button");
			shadeEl.type = "button";
			shadeEl.classList.add("draw-in-canvas-custom-color-shade");
			shadeEl.dataset.shadeIndex = index.toString();

			this.colorPaletteDisposers.push(
				this.addListener(shadeEl, "pointerdown", this.handleColorSwatchPointerDown),
				this.addListener(shadeEl, "click", this.handleCustomColorShadeClick),
			);

			shadesEl.appendChild(shadeEl);
		}

		return shadesEl;
	}

	private createCustomColorControlEl(): HTMLElement {
		const controlEl = activeDocument.createElement("div");
		controlEl.classList.add("draw-in-canvas-custom-color-control");

		const fieldEl = activeDocument.createElement("div");
		fieldEl.classList.add("draw-in-canvas-custom-color-field");

		const inputId = createStrokeId();
		const labelEl = activeDocument.createElement("label");
		labelEl.htmlFor = inputId;
		labelEl.textContent = "Hex color";

		const inputEl = activeDocument.createElement("input");
		inputEl.id = inputId;
		inputEl.classList.add("draw-in-canvas-custom-color-hex-input");
		inputEl.type = "text";
		inputEl.inputMode = "text";
		inputEl.maxLength = 7;
		inputEl.pattern = "#?[0-9A-Fa-f]{6}";
		inputEl.placeholder = "#123456";
		inputEl.spellcheck = false;
		inputEl.value = formatHexColor(this.customColorHex);
		inputEl.setAttribute("aria-label", "Custom hex stroke color");

		fieldEl.append(labelEl, inputEl);

		const shadesEl = this.createCustomColorShadesEl("Custom color shades");

		this.colorPaletteDisposers.push(
			this.addListener(inputEl, "pointerdown", this.handleCustomColorHexPointerDown),
			this.addListener(inputEl, "focus", this.handleCustomColorHexFocus),
			this.addListener(inputEl, "click", this.handleCustomColorHexClick),
			this.addListener(inputEl, "input", this.handleCustomColorHexInput),
			this.addListener(inputEl, "change", this.handleCustomColorHexChange),
			this.addListener(inputEl, "blur", this.handleCustomColorHexChange),
			this.addListener(inputEl, "keydown", this.handleCustomColorHexKeyDown),
		);

		controlEl.append(fieldEl, shadesEl);
		return controlEl;
	}

	private createStrokeSettingsControlEl(): HTMLElement {
		const controlEl = activeDocument.createElement("div");
		controlEl.classList.add("draw-in-canvas-stroke-settings-control");

		const strokeSectionEl = activeDocument.createElement("div");
		strokeSectionEl.classList.add("draw-in-canvas-palette-section");
		strokeSectionEl.appendChild(this.createPaletteSectionTitleEl("Stroke"));
		strokeSectionEl.append(
			this.createStrokeWidthSliderControlEl(),
			this.createStrokeHardnessSliderControlEl(),
			this.createStrokeOpacitySliderControlEl(),
		);
		controlEl.appendChild(strokeSectionEl);
		controlEl.appendChild(this.createHandwritingControlsEl());

		return controlEl;
	}

	private createStrokeWidthSliderControlEl(): HTMLElement {
		const inputId = createStrokeId();
		const value = normalizeStrokeWidth(this.getStrokeSettingsPaletteStyle()?.width ?? this.settings.strokeWidth);
		const sliderEl = activeDocument.createElement("input");
		sliderEl.id = inputId;
		sliderEl.classList.add("draw-in-canvas-stroke-width-slider", "draw-in-canvas-stroke-width-slider-control");
		sliderEl.type = "range";
		sliderEl.min = STROKE_WIDTH_MIN.toString();
		sliderEl.max = STROKE_WIDTH_MAX.toString();
		sliderEl.step = STROKE_WIDTH_STEP.toString();
		sliderEl.value = value.toString();
		sliderEl.setAttribute("aria-label", "Stroke width");

		this.strokeSettingsPaletteDisposers.push(
			this.addListener(sliderEl, "keydown", this.handleStrokeWidthSliderKeyDown),
			this.addListener(sliderEl, "input", this.handleStrokeWidthSliderInput),
		);

		const controlEl = createSliderControlEl(
			inputId,
			"Width",
			"draw-in-canvas-stroke-width-value",
			formatStrokeWidth(value),
			sliderEl,
		);
		controlEl.querySelector("output")?.classList.add("draw-in-canvas-stroke-width-slider-value");
		return controlEl;
	}

	private createStrokeHardnessSliderControlEl(): HTMLElement {
		const inputId = createStrokeId();
		const value = normalizeStrokeHardness(this.getStrokeSettingsPaletteStyle()?.hardness ?? this.settings.strokeHardness);
		const sliderEl = activeDocument.createElement("input");
		sliderEl.id = inputId;
		sliderEl.classList.add("draw-in-canvas-stroke-width-slider", "draw-in-canvas-stroke-hardness-slider");
		sliderEl.type = "range";
		sliderEl.min = STROKE_HARDNESS_MIN.toString();
		sliderEl.max = STROKE_HARDNESS_MAX.toString();
		sliderEl.step = STROKE_HARDNESS_STEP.toString();
		sliderEl.value = value.toString();
		sliderEl.setAttribute("aria-label", "Stroke hardness");

		this.strokeSettingsPaletteDisposers.push(
			this.addListener(sliderEl, "keydown", this.handleStrokeWidthSliderKeyDown),
			this.addListener(sliderEl, "input", this.handleStrokeHardnessSliderInput),
		);

		const controlEl = createSliderControlEl(
			inputId,
			"Hardness",
			"draw-in-canvas-stroke-width-value",
			formatStrokeHardness(value),
			sliderEl,
		);
		controlEl.querySelector("output")?.classList.add("draw-in-canvas-stroke-hardness-value");
		return controlEl;
	}

	private createStrokeOpacitySliderControlEl(): HTMLElement {
		const inputId = createStrokeId();
		const value = normalizeStrokeOpacity(this.getStrokeSettingsPaletteStyle()?.opacity ?? this.settings.strokeOpacity);
		const sliderEl = activeDocument.createElement("input");
		sliderEl.id = inputId;
		sliderEl.classList.add("draw-in-canvas-stroke-width-slider", "draw-in-canvas-stroke-opacity-slider");
		sliderEl.type = "range";
		sliderEl.min = STROKE_OPACITY_MIN.toString();
		sliderEl.max = STROKE_OPACITY_MAX.toString();
		sliderEl.step = STROKE_OPACITY_STEP.toString();
		sliderEl.value = value.toString();
		sliderEl.setAttribute("aria-label", "Stroke opacity");

		this.strokeSettingsPaletteDisposers.push(
			this.addListener(sliderEl, "keydown", this.handleStrokeWidthSliderKeyDown),
			this.addListener(sliderEl, "input", this.handleStrokeOpacitySliderInput),
		);

		const controlEl = createSliderControlEl(
			inputId,
			"Opacity",
			"draw-in-canvas-stroke-width-value",
			formatStrokeOpacity(value),
			sliderEl,
		);
		controlEl.querySelector("output")?.classList.add("draw-in-canvas-stroke-opacity-value");
		return controlEl;
	}

	private createHandwritingControlsEl(): HTMLElement {
		const sectionEl = activeDocument.createElement("div");
		const titleId = createStrokeId();
		const handwriting = this.getStrokeSettingsPaletteStyle()?.handwriting ?? createStrokeHandwriting(this.settings);
		sectionEl.classList.add("draw-in-canvas-palette-section", "draw-in-canvas-freehand-controls");
		sectionEl.setAttribute("aria-labelledby", titleId);

		const headerEl = activeDocument.createElement("div");
		headerEl.classList.add("draw-in-canvas-palette-section-header");

		const titleEl = this.createPaletteSectionTitleEl("Handwriting");
		titleEl.id = titleId;

		const headerActionsEl = activeDocument.createElement("div");
		headerActionsEl.classList.add("draw-in-canvas-palette-section-actions");

		const resetButtonEl = activeDocument.createElement("button");
		resetButtonEl.type = "button";
		resetButtonEl.classList.add("draw-in-canvas-palette-reset-button");
		resetButtonEl.textContent = "Reset";
		resetButtonEl.setAttribute("aria-label", "Reset handwriting controls to defaults");

		const toggleLabelEl = activeDocument.createElement("label");
		toggleLabelEl.classList.add("draw-in-canvas-handwriting-toggle");

		const toggleEl = activeDocument.createElement("input");
		toggleEl.classList.add("draw-in-canvas-handwriting-toggle-input");
		toggleEl.type = "checkbox";
		toggleEl.checked = handwriting.enabled;
		toggleEl.setAttribute("aria-label", "Enable handwritten strokes");

		const toggleTextEl = activeDocument.createElement("span");
		toggleTextEl.textContent = "On";

		toggleLabelEl.append(toggleEl, toggleTextEl);
		headerActionsEl.append(resetButtonEl, toggleLabelEl);
		headerEl.append(titleEl, headerActionsEl);
		sectionEl.appendChild(headerEl);


		for (const setting of getFreehandSliderSettingKeys()) {
			sectionEl.appendChild(this.createFreehandSliderControlEl(setting));
		}

		this.strokeSettingsPaletteDisposers.push(
			this.addListener(toggleEl, "change", this.handleHandwritingToggleChange),
			this.addListener(resetButtonEl, "click", this.handleFreehandResetClick),
		);

		return sectionEl;
	}

	private createPaletteSectionTitleEl(text: string): HTMLElement {
		const titleEl = activeDocument.createElement("div");
		titleEl.classList.add("draw-in-canvas-palette-section-title");
		titleEl.textContent = text;
		return titleEl;
	}

	private createFreehandSliderControlEl(setting: FreehandSliderSetting): HTMLElement {
		const slider = FREEHAND_SLIDER_SETTINGS[setting];
		const inputId = createStrokeId();
		const handwriting = this.getStrokeSettingsPaletteStyle()?.handwriting ?? createStrokeHandwriting(this.settings);
		const value = getStrokeHandwritingSliderValue(handwriting, setting);
		const sliderEl = activeDocument.createElement("input");
		sliderEl.id = inputId;
		sliderEl.classList.add("draw-in-canvas-stroke-width-slider", "draw-in-canvas-freehand-slider");
		sliderEl.type = "range";
		sliderEl.min = slider.min.toString();
		sliderEl.max = slider.max.toString();
		sliderEl.step = slider.step.toString();
		sliderEl.value = value.toString();
		sliderEl.dataset.freehandSetting = setting;
		sliderEl.setAttribute("aria-label", slider.ariaLabel);
		sliderEl.disabled = !handwriting.enabled;

		this.strokeSettingsPaletteDisposers.push(
			this.addListener(sliderEl, "input", this.handleFreehandSliderInput),
		);

		const valueClassName = "draw-in-canvas-stroke-width-value";
		const controlEl = createSliderControlEl(
			inputId,
			slider.label,
			valueClassName,
			formatFreehandSliderValue(setting, value),
			sliderEl,
		);
		controlEl.classList.add("draw-in-canvas-freehand-control");
		controlEl.querySelector("output")?.setAttribute("data-freehand-value", setting);
		return controlEl;
	}

	private setStrokeWidth(width: number): void {
		const strokeWidth = normalizeStrokeWidth(width);

		if (strokeWidth === normalizeStrokeWidth(this.settings.strokeWidth)) {
			return;
		}

		this.settings = {...this.settings, strokeWidth};
		this.requestSetStrokeWidth(strokeWidth);
		this.syncBrushControls();
		this.syncStrokeSettingsPaletteControls();
	}

	private setStrokeHardness(hardness: number): void {
		const strokeHardness = normalizeStrokeHardness(hardness);

		if (strokeHardness === normalizeStrokeHardness(this.settings.strokeHardness)) {
			return;
		}

		this.settings = {...this.settings, strokeHardness};
		this.requestSetStrokeHardness(strokeHardness);
		this.syncStrokeSettingsPaletteControls();
	}

	private setStrokeOpacity(opacity: number): void {
		const strokeOpacity = normalizeStrokeOpacity(opacity);

		if (strokeOpacity === normalizeStrokeOpacity(this.settings.strokeOpacity)) {
			return;
		}

		this.settings = {...this.settings, strokeOpacity};
		this.requestSetStrokeOpacity(strokeOpacity);
		this.syncBrushControls();
		this.syncStrokeSettingsPaletteControls();
	}

	private setFreehandSliderValue(setting: FreehandSliderSetting, value: number): void {
		const nextValue = normalizeFreehandSliderValue(setting, value);

		if (nextValue === normalizeFreehandSliderValue(setting, this.settings[setting])) {
			return;
		}

		this.requestSetFreehandSliderValue(setting, nextValue);
		this.settings = {...this.settings, [setting]: nextValue};
		this.syncStrokeSettingsPaletteControls();
	}

	private resetFreehandSliderValues(): void {
		let nextSettings = this.settings;

		for (const setting of getFreehandSliderSettingKeys()) {
			const defaultValue = FREEHAND_SLIDER_SETTINGS[setting].defaultValue;

			if (normalizeFreehandSliderValue(setting, nextSettings[setting]) === defaultValue) {
				continue;
			}

			nextSettings = {...nextSettings, [setting]: defaultValue};
			this.requestSetFreehandSliderValue(setting, defaultValue);
		}

		this.settings = nextSettings;
		this.syncStrokeSettingsPaletteControls();
	}

	private setBeautifulStrokes(enabled: boolean): void {
		if (enabled === this.settings.beautifulStrokes) {
			return;
		}

		this.settings = {...this.settings, beautifulStrokes: enabled};
		this.requestSetBeautifulStrokes(enabled);
		this.syncStrokeSettingsPaletteControls();
	}

	private setSelectedStrokeWidth(width: number): void {
		const strokeWidth = normalizeStrokeWidth(width);
		this.updateSelectedStrokeStyles((style) => ({...style, width: strokeWidth}));
	}

	private setSelectedStrokeHardness(hardness: number): void {
		const strokeHardness = normalizeStrokeHardness(hardness);
		this.updateSelectedStrokeStyles((style) => ({...style, hardness: strokeHardness}));
	}

	private setSelectedStrokeOpacity(opacity: number): void {
		const strokeOpacity = normalizeStrokeOpacity(opacity);
		this.updateSelectedStrokeStyles((style) => ({...style, opacity: strokeOpacity}));
	}

	private setSelectedStrokeFreehandSliderValue(setting: FreehandSliderSetting, value: number): void {
		const nextValue = normalizeFreehandSliderValue(setting, value);
		this.updateSelectedStrokeStyles((style) => ({
			...style,
			handwriting: getStrokeHandwritingWithSliderValue(style.handwriting, setting, nextValue),
		}));
	}

	private resetSelectedStrokeFreehandSliderValues(): void {
		this.updateSelectedStrokeStyles((style) => ({
			...style,
			handwriting: getDefaultStrokeHandwriting(style.handwriting.enabled),
		}));
	}

	private setSelectedStrokeBeautifulStrokes(enabled: boolean): void {
		this.updateSelectedStrokeStyles((style) => ({
			...style,
			handwriting: {...style.handwriting, enabled},
		}));
	}

	private updateSelectedStrokeStyles(getNextStyle: (style: CanvasStrokeStyle) => CanvasStrokeStyle): void {
		const strokeIds = this.getSelectedStrokeIds();

		if (strokeIds.length === 0) {
			this.closeStrokeSettingsPalette();
			return;
		}

		const changesByStrokeId = new Map<string, StrokeStyleChange>();

		for (const change of this.pendingSelectedStrokeStyleChanges ?? []) {
			changesByStrokeId.set(change.strokeId, {
				strokeId: change.strokeId,
				previousStyle: cloneStrokeStyle(change.previousStyle),
				nextStyle: cloneStrokeStyle(change.nextStyle),
			});
		}

		let didApplyStyle = false;

		for (const strokeId of strokeIds) {
			const stroke = this.findStroke(strokeId);

			if (!stroke) {
				continue;
			}

			const currentStyle = getStrokeStyle(stroke);
			const nextStyle = cloneStrokeStyle(getNextStyle(currentStyle));
			const existingChange = changesByStrokeId.get(strokeId);
			const previousStyle = existingChange ? cloneStrokeStyle(existingChange.previousStyle) : currentStyle;

			if (areStrokeStylesEqual(currentStyle, nextStyle)) {
				continue;
			}

			if (areStrokeStylesEqual(previousStyle, nextStyle)) {
				changesByStrokeId.delete(strokeId);
			} else {
				changesByStrokeId.set(strokeId, {
					strokeId,
					previousStyle,
					nextStyle: cloneStrokeStyle(nextStyle),
				});
			}

			if (this.applyStrokeStyle(stroke, nextStyle)) {
				didApplyStyle = true;
			}
		}

		this.pendingSelectedStrokeStyleChanges = Array.from(changesByStrokeId.values())
			.filter((change) => !areStrokeStylesEqual(change.previousStyle, change.nextStyle));

		if (!didApplyStyle && this.pendingSelectedStrokeStyleChanges.length === 0) {
			return;
		}

		this.syncStrokeSettingsPaletteControls();
		this.syncBrushControls();
		this.renderSelectionBox();
		this.positionStrokeSettingsPalette();
		this.scheduleSave();
	}

	private applyStrokeStyle(stroke: CanvasStroke, style: CanvasStrokeStyle): boolean {
		const nextStyle = cloneStrokeStyle(style);

		if (areStrokeStylesEqual(getStrokeStyle(stroke), nextStyle)) {
			return false;
		}

		const previousBounds = this.strokeBoundsById.get(stroke.id) ?? this.setStrokeBounds(stroke);
		const previousWidth = stroke.width;
		this.strokePathCache.invalidateStroke(stroke.id);
		setStrokeStyle(stroke, nextStyle);

		const nextBounds = this.setStrokeBounds(stroke);

		if (nextBounds) {
			this.strokeSpatialIndex.updateBounds(stroke.id, getStrokeSpatialIndexBounds(nextBounds, stroke.width));
		} else {
			this.strokeSpatialIndex.remove(stroke.id);
		}

		this.invalidateRasterTilesForStrokeGeometries([
			{bounds: previousBounds, strokeWidth: previousWidth},
			{bounds: nextBounds, strokeWidth: stroke.width},
		]);
		this.updateStrokeElement(stroke);
		return true;
	}

	private openBrushPreview(event: PointerEvent, triggerEl: HTMLElement, setting: BrushSliderSetting): void {
		this.closeBrushPreview();
		this.brushPreviewState = {
			pointerId: event.pointerId,
			triggerEl,
			setting,
			x: event.clientX,
			y: event.clientY,
		};

		trySetPointerCapture(triggerEl, event.pointerId);
		this.brushPreviewDisposers.push(
			this.addListener(activeDocument, "pointermove", this.handleBrushPreviewPointerMove, true),
			this.addListener(activeDocument, "pointerup", this.handleBrushPreviewPointerUp, true),
			this.addListener(activeDocument, "pointercancel", this.handleBrushPreviewPointerUp, true),
			this.addListener(window, "blur", this.handleBrushPreviewWindowBlur),
		);

		this.positionBrushPreview(event.clientX, event.clientY);
		this.updateBrushPreview(setting);
	}

	private closeBrushPreview(): void {
		for (const dispose of this.brushPreviewDisposers.splice(0)) {
			dispose();
		}

		const state = this.brushPreviewState;

		if (state?.triggerEl.hasPointerCapture(state.pointerId)) {
			state.triggerEl.releasePointerCapture(state.pointerId);
		}

		this.brushPreviewEl?.remove();
		this.brushPreviewEl = null;
		this.brushPreviewState = null;
	}

	private positionBrushPreview(x: number, y: number): void {
		const previewEl = this.ensureBrushPreviewEl();
		const state = this.brushPreviewState;

		if (state) {
			state.x = x;
			state.y = y;
		}

		const previewRect = previewEl.getBoundingClientRect();
		const margin = 8;
		const gap = 18;
		const previewWidth = previewRect.width || 96;
		const previewHeight = previewRect.height || 56;
		const left = Math.max(margin, Math.min(x + gap, window.innerWidth - previewWidth - margin));
		const top = Math.max(margin, Math.min(y - previewHeight / 2, window.innerHeight - previewHeight - margin));

		previewEl.setCssStyles({
			left: `${left}px`,
			top: `${top}px`,
		});
	}

	private updateBrushPreview(activeSetting = this.brushPreviewState?.setting ?? "size"): void {
		const state = this.brushPreviewState;

		if (!state) {
			return;
		}

		const mode = this.getBrushControlsTarget();
		const style = this.getBrushControlsStyle();
		const strokeWidth = normalizeStrokeWidth(style.width);
		const strokeOpacity = normalizeStrokeOpacity(style.opacity);
		const previewEl = this.ensureBrushPreviewEl();
		const valueEl = previewEl.querySelector<HTMLElement>(".draw-in-canvas-brush-preview-value");
		const detailEl = previewEl.querySelector<HTMLElement>(".draw-in-canvas-brush-preview-detail");

		previewEl.dataset.brushPreviewSetting = activeSetting;
		previewEl.setCssProps({
			"--draw-in-canvas-brush-preview-size": `${Math.max(4, strokeWidth)}px`,
			"--draw-in-canvas-brush-preview-color": this.getStrokeColorForTarget(mode),
			"--draw-in-canvas-brush-preview-opacity": formatStrokeOpacityRatio(strokeOpacity),
		});

		if (valueEl) {
			valueEl.textContent = activeSetting === "opacity" ? formatStrokeOpacity(strokeOpacity) : formatStrokeWidth(strokeWidth);
		}

		if (detailEl) {
			detailEl.textContent = activeSetting === "opacity"
				? `${formatStrokeWidth(strokeWidth)} ${mode === "selection" ? "stroke" : "brush"}`
				: `${formatStrokeOpacity(strokeOpacity)} opacity`;
		}

		this.positionBrushPreview(state.x, state.y);
	}

	private ensureBrushPreviewEl(): HTMLElement {
		if (this.brushPreviewEl?.isConnected) {
			return this.brushPreviewEl;
		}

		const previewEl = activeDocument.createElement("div");
		previewEl.classList.add("draw-in-canvas-brush-preview");
		previewEl.setAttribute("aria-hidden", "true");

		const sampleEl = activeDocument.createElement("span");
		sampleEl.classList.add("draw-in-canvas-brush-preview-sample");

		const dotEl = activeDocument.createElement("span");
		dotEl.classList.add("draw-in-canvas-brush-preview-dot");
		sampleEl.appendChild(dotEl);

		const textEl = activeDocument.createElement("span");
		textEl.classList.add("draw-in-canvas-brush-preview-text");

		const valueEl = activeDocument.createElement("span");
		valueEl.classList.add("draw-in-canvas-brush-preview-value");

		const detailEl = activeDocument.createElement("span");
		detailEl.classList.add("draw-in-canvas-brush-preview-detail");

		textEl.append(valueEl, detailEl);
		previewEl.append(sampleEl, textEl);
		activeDocument.body.appendChild(previewEl);
		this.brushPreviewEl = previewEl;
		return previewEl;
	}

	private clearToolbarPressState(): void {
		const pressState = this.toolbarPressState;

		if (!pressState) {
			return;
		}

		window.clearTimeout(pressState.timeoutId);

		if (this.toolbarButtonEl?.hasPointerCapture(pressState.pointerId)) {
			this.toolbarButtonEl.releasePointerCapture(pressState.pointerId);
		}

		this.toolbarPressState = null;
	}

	private syncCanvasHistoryButtonListeners(controlsEl: HTMLElement): void {
		const undoButtonEl = findCanvasControlButton(controlsEl, "Undo");
		const redoButtonEl = findCanvasControlButton(controlsEl, "Redo");

		if (this.undoButtonEl === undoButtonEl && this.redoButtonEl === redoButtonEl) {
			this.syncCanvasUndoRedoButtons();
			return;
		}

		this.removeCanvasHistoryButtonListeners();
		this.undoButtonEl = undoButtonEl;
		this.redoButtonEl = redoButtonEl;

		if (undoButtonEl) {
			this.canvasHistoryButtonDisposers.push(
				this.addListener(undoButtonEl, "pointerdown", this.handleCanvasUndoPointerDown),
				this.addListener(undoButtonEl, "click", this.handleCanvasUndoClick),
				this.addListener(undoButtonEl, "keydown", this.handleCanvasUndoKeyDown),
			);
		}

		if (redoButtonEl) {
			this.canvasHistoryButtonDisposers.push(
				this.addListener(redoButtonEl, "pointerdown", this.handleCanvasRedoPointerDown),
				this.addListener(redoButtonEl, "click", this.handleCanvasRedoClick),
				this.addListener(redoButtonEl, "keydown", this.handleCanvasRedoKeyDown),
			);
		}

		this.syncCanvasUndoRedoButtons();
	}

	private removeCanvasHistoryButtonListeners(): void {
		for (const dispose of this.canvasHistoryButtonDisposers.splice(0)) {
			dispose();
		}

		this.undoButtonEl = null;
		this.suppressNextNativeUndoClick = false;
		this.suppressNextNativeRedoClick = false;
		this.redoButtonEl = null;
	}

	private syncCanvasUndoRedoButtons(): void {
		this.undoButtonEl?.classList.toggle("draw-in-canvas-can-undo", this.undoStack.length > 0);
		this.redoButtonEl?.classList.toggle("draw-in-canvas-can-redo", this.redoStack.length > 0);
	}

	private syncStrokeInteractionListeners(): void {
		const strokeInteractionEl = this.findCanvasWrapperEl();

		if (this.strokeInteractionEl === strokeInteractionEl) {
			return;
		}

		this.removeStrokeInteractionListeners();
		this.strokeInteractionEl = strokeInteractionEl;
		this.strokeInteractionDisposers.push(
			this.addListener(strokeInteractionEl, "pointerdown", this.handleStrokePointerDown, true),
			this.addListener(strokeInteractionEl, "pointermove", this.handleStrokePointerMove, true),
			this.addListener(strokeInteractionEl, "pointerup", this.handleStrokePointerUp, true),
			this.addListener(strokeInteractionEl, "pointercancel", this.handleStrokePointerUp, true),
			this.addListener(strokeInteractionEl, "pointerleave", this.handleStrokePointerLeave, true),
			this.addListener(window, "keydown", this.handleWindowKeyDown, true),
			this.addListener(activeDocument, "keydown", this.handleDocumentKeyDown, true),
			this.addListener(activeDocument, "keyup", this.handleDocumentKeyUp, true),
			this.addListener(window, "blur", this.handleWindowBlur),
			this.addListener(window, "resize", this.handleWindowResize),
		);

		if (typeof ResizeObserver !== "undefined") {
			const resizeObserver = new ResizeObserver(() => this.handleWindowResize());
			resizeObserver.observe(strokeInteractionEl);
			this.strokeInteractionDisposers.push(() => resizeObserver.disconnect());
		}
	}

	private removeStrokeInteractionListeners(): void {
		this.setInteractionCursor(null);
		for (const dispose of this.strokeInteractionDisposers.splice(0)) {
			dispose();
		}

		this.isSpaceKeyPressed = false;
		this.strokeInteractionEl = null;
	}

	private observeCanvasDom(): void {
		this.mutationObserver = new MutationObserver((records) => this.scheduleCanvasDomSync(getCanvasDomMutationSyncFlags(records)));
		this.syncCanvasDomObserver();
	}

	private syncCanvasDomObserver(): void {
		if (!this.mutationObserver) {
			return;
		}

		const shouldObserveAttributes = this.settings.allowTinyCanvasElements;

		if (this.isObservingCanvasAttributes === shouldObserveAttributes) {
			return;
		}

		this.mutationObserver.disconnect();
		this.mutationObserver.observe(this.target.containerEl, shouldObserveAttributes ? {
			attributes: true,
			attributeFilter: ["class", "style"],
			attributeOldValue: true,
			childList: true,
			subtree: true,
		} : {
			childList: true,
			subtree: true,
		});
		this.isObservingCanvasAttributes = shouldObserveAttributes;
	}

	private scheduleCanvasDomSync(flags: CanvasDomMutationSyncFlags = CANVAS_DOM_MUTATION_SYNC_ALL): void {
		this.pendingDomSyncFlags = this.pendingDomSyncFlags
			? mergeCanvasDomMutationSyncFlags(this.pendingDomSyncFlags, flags)
			: flags;

		if (this.domSyncFrameId !== null) {
			return;
		}

		this.domSyncFrameId = window.requestAnimationFrame(() => {
			const syncFlags = this.pendingDomSyncFlags ?? CANVAS_DOM_MUTATION_SYNC_ALL;
			this.pendingDomSyncFlags = null;
			this.domSyncFrameId = null;
			this.mountRenderLayer();
			this.injectToolbarButton();
			const didTinyControlScaleChange = this.syncTinyCanvasFeaturesForDomChange(syncFlags);
			if (this.selectedStrokeIds.size > 0 && !this.dragState && !this.resizeState && !this.nativeSelectionDragState) {
				if (didTinyControlScaleChange) {
					this.renderSelectionBox();
				} else {
					this.syncSelectedStrokeScaleMenuPosition();
				}
			}
			this.syncBrushControlsMountState();
		});
	}

	private syncTinyCanvasFeatureState(): boolean {
		const didTinyControlScaleChange = this.syncTinyControlScale();
		this.nativeCanvasLimits.setEnabled(this.settings.allowTinyCanvasElements);
		this.nativeElementScaleControls.setEnabled(this.settings.allowTinyCanvasElements);
		return didTinyControlScaleChange;
	}

	private syncTinyCanvasFeaturesForDomChange(flags: CanvasDomMutationSyncFlags): boolean {
		if (this.settings.allowTinyCanvasElements) {
			const didTinyControlScaleChange = flags.syncTinyCanvasControls ? this.syncTinyControlScale() : false;
			this.nativeCanvasLimits.setEnabled(true);

			if (flags.syncNativeElementControls) {
				this.nativeElementScaleControls.syncForCanvasDomChange();
			}

			return didTinyControlScaleChange;
		}

		if (flags.syncNativeElementControls) {
			this.nativeElementScaleControls.syncForCanvasDomChange();
		}

		return false;
	}

	private renderStrokes(): void {
		if (!this.svgEl) {
			return;
		}

		this.renderVisibleStrokeElements();
		this.renderSelectionBox();
	}

	private syncRenderViewportObserver(worldEl: HTMLElement): void {
		if (this.renderViewportObservedEl === worldEl) {
			return;
		}

		this.disconnectRenderViewportObserver();

		this.renderViewportObserver = new MutationObserver(() => this.scheduleRenderViewportSync());
		this.renderViewportObserver.observe(worldEl, {
			attributes: true,
			attributeFilter: ["style"],
		});
		this.renderViewportObservedEl = worldEl;
	}

	private disconnectRenderViewportObserver(): void {
		this.renderViewportObserver?.disconnect();
		this.renderViewportObserver = null;
		this.renderViewportObservedEl = null;
	}

	private scheduleRenderViewportSync(): void {
		if (this.renderViewportFrameId !== null) {
			return;
		}

		this.renderViewportFrameId = window.requestAnimationFrame(() => {
			this.renderViewportFrameId = null;
			this.syncVisibleStrokeElements();

			if (this.selectedStrokeIds.size > 0 && !this.dragState && !this.resizeState && !this.nativeSelectionDragState) {
				this.renderSelectionBox();
			}
		});
	}

	// Fast path for the stroke-commit hot path. Full visible-scene rebuilds during
	// rapid handwriting delay processing of the next stroke's input — felt as lag
	// between the short strokes of letter writing. Committed strokes are almost
	// always pure appends at the end of the render order, so new elements can be
	// appended (merging into the trailing batch when the style matches) without
	// touching the rest of the scene. Any deviation falls back to a full rebuild.
	private tryRenderAppendedStrokes(): boolean {
		if (!this.svgEl) {
			return false;
		}

		if (this.renderedRasterViewportKey !== "" || this.strokeRasterEls.length > 0 || this.strokeRasterTileEls.length > 0) {
			return false;
		}

		if (this.selectedStrokeIds.size > 0) {
			return false;
		}

		const visibleStrokeIds = this.getVisibleStrokeIds();

		// Element count never exceeds stroke count, so below the raster threshold
		// the scene is guaranteed to stay on the incremental SVG path.
		if (visibleStrokeIds.length >= DENSE_STROKE_RASTER_RENDER_THRESHOLD) {
			return false;
		}

		const previousCount = this.renderedStrokeIds.length;

		if (visibleStrokeIds.length < previousCount) {
			return false;
		}

		for (let index = 0; index < previousCount; index++) {
			if (this.renderedStrokeIds[index] !== visibleStrokeIds[index]) {
				return false;
			}
		}

		const anchor = this.getStrokeRenderAnchor();
		const appendedStrokes: CanvasStroke[] = [];

		for (let index = previousCount; index < visibleStrokeIds.length; index++) {
			const stroke = this.findStroke(visibleStrokeIds[index] ?? "");

			if (!stroke) {
				return false;
			}

			appendedStrokes.push(stroke);
		}

		for (const stroke of appendedStrokes) {
			this.appendRenderedStrokeEl(stroke, anchor);
		}

		return true;
	}

	private appendRenderedStrokeEl(stroke: CanvasStroke, anchor: ChildNode | null): void {
		if (!this.svgEl) {
			return;
		}

		const batchKey = this.getStrokeRenderBatchKey(stroke);

		if (batchKey !== null) {
			if (this.lastRenderedBatchEl
				&& this.lastRenderedBatchKey === batchKey
				&& this.lastRenderedBatchEl.isConnected) {
				const pathData = this.getStrokeRenderPathData(stroke, true);

				if (pathData.length > 0) {
					const existingPathData = this.lastRenderedBatchEl.getAttribute("d") ?? "";
					this.lastRenderedBatchEl.setAttribute("d", existingPathData.length > 0 ? `${existingPathData} ${pathData}` : pathData);
					const strokeCount = Number(this.lastRenderedBatchEl.dataset.strokeCount ?? "1") + 1;
					this.lastRenderedBatchEl.dataset.strokeCount = strokeCount.toString();
				}
			} else {
				// A fresh single-stroke batch is visually identical to the group a full
				// rebuild would create, and lets following same-style strokes merge in.
				// Selection triggers a full re-render that normalizes the structure.
				const batchEl = this.createStrokeBatchPathEl([stroke]);
				this.svgEl.insertBefore(batchEl, anchor);
				this.lastRenderedBatchEl = batchEl;
				this.lastRenderedBatchKey = batchKey;
			}
		} else {
			const groupEl = this.createStrokeGroupEl(stroke);
			this.svgEl.insertBefore(groupEl, anchor);
			this.lastRenderedBatchEl = null;
			this.lastRenderedBatchKey = null;
		}

		this.renderedStrokeIds.push(stroke.id);
	}

	private scheduleCommittedStrokeRender(previewEl: SVGGElement | null): void {
		this.pendingCommitPreviewEls.push(previewEl);

		if (this.commitRenderFrameId !== null) {
			return;
		}

		this.commitRenderFrameId = window.requestAnimationFrame(() => {
			this.commitRenderFrameId = null;
			this.flushCommittedStrokeRenders();
		});
	}

	private flushCommittedStrokeRenders(): void {
		for (const previewEl of this.pendingCommitPreviewEls.splice(0)) {
			previewEl?.remove();
		}

		// Removing the preview and inserting the final elements happen in the same
		// frame callback, so the stroke never visually disappears in between.
		if (!this.tryRenderAppendedStrokes()) {
			this.renderVisibleStrokeElements();
		}
	}

	private renderVisibleStrokeElements(): void {
		if (!this.svgEl) {
			return;
		}

		const tiledRasterRequest = this.getTiledRasterRenderRequest();

		if (tiledRasterRequest) {
			this.renderTiledRasterStrokeElements(tiledRasterRequest);
			return;
		}

		this.renderVisibleStrokeIds(this.getVisibleStrokeIds());
	}

	private renderVisibleStrokeIds(visibleStrokeIds: readonly string[]): void {
		if (!this.svgEl) {
			return;
		}

		this.clearRenderedStrokeElements();
		const renderResult = this.createStrokeRenderFragment(visibleStrokeIds);
		this.svgEl.insertBefore(renderResult.fragment, this.getStrokeRenderAnchor());
		this.renderedStrokeIds = [...visibleStrokeIds];
		this.renderedSelectedStrokeIds = this.getVisibleSelectedStrokeIds(visibleStrokeIds);
		this.renderedRasterViewportKey = renderResult.rasterViewportKey;
	}

	private renderTiledRasterStrokeElements(request: TiledRasterRenderRequest): void {
		if (!this.svgEl) {
			return;
		}

		this.clearRenderedStrokeElements();
		this.svgEl.insertBefore(this.createStrokeTiledRasterRenderFragment(request), this.getStrokeRenderAnchor());
		this.renderedStrokeIds = [];
		this.renderedSelectedStrokeIds = [];
		this.renderedRasterViewportKey = request.rasterViewportKey;
	}

	private syncVisibleStrokeElements(): void {
		if (!this.svgEl) {
			return;
		}

		this.syncRenderLayerSize();

		const tiledRasterRequest = this.getTiledRasterRenderRequest();

		if (tiledRasterRequest) {
			if (!this.areRenderedTiledRasterElementsCurrent(tiledRasterRequest)) {
				this.renderTiledRasterStrokeElements(tiledRasterRequest);
			}

			return;
		}

		const visibleStrokeIds = this.getVisibleStrokeIds();

		if (this.areRenderedStrokeIdsCurrent(visibleStrokeIds)) {
			return;
		}

		this.renderVisibleStrokeIds(visibleStrokeIds);
	}

	private areRenderedTiledRasterElementsCurrent(request: TiledRasterRenderRequest): boolean {
		return this.strokeRasterTileEls.length === request.entries.length
			&& this.strokeRasterTileEls.length > 0
			&& this.strokeGroupById.size === 0
			&& this.strokeBatchEls.length === 0
			&& this.strokeRasterEls.length === 0
			&& this.strokeRasterTileEls.every((tileEl) => tileEl.isConnected)
			&& this.renderedRasterViewportKey === request.rasterViewportKey;
	}

	private areRenderedStrokeIdsCurrent(visibleStrokeIds: readonly string[]): boolean {
		const visibleSelectedStrokeIds = this.getVisibleSelectedStrokeIds(visibleStrokeIds);
		const currentRasterViewportKey = this.getCurrentRasterViewportKey();

		return areIdOrdersEqual(this.renderedStrokeIds, visibleStrokeIds)
			&& areIdOrdersEqual(this.renderedSelectedStrokeIds, visibleSelectedStrokeIds)
			&& visibleSelectedStrokeIds.every((strokeId) => Boolean(this.findStrokeGroupEl(strokeId)))
			&& this.strokeBatchEls.every((batchEl) => batchEl.isConnected)
			&& this.strokeRasterEls.every((rasterEl) => rasterEl.isConnected)
			&& this.strokeRasterTileEls.every((tileEl) => tileEl.isConnected)
			&& this.renderedRasterViewportKey === currentRasterViewportKey;
	}

	private getVisibleSelectedStrokeIds(visibleStrokeIds: readonly string[]): string[] {
		return visibleStrokeIds.filter((strokeId) => this.selectedStrokeIds.has(strokeId));
	}

	private getCurrentRasterViewportKey(): string {
		const viewportBounds = this.getRenderViewportBounds();

		if (this.strokeRasterTileEls.length > 0) {
			return this.getTiledRasterViewportKey(viewportBounds);
		}

		if (this.strokeRasterEls.length > 0) {
			return this.getRasterViewportKey(viewportBounds);
		}

		return "";
	}

	private clearRenderedStrokeElements(): void {
		this.cancelPendingRasterRenders();
		for (const groupEl of this.strokeGroupById.values()) {
			groupEl.remove();
		}

		this.strokeGroupById.clear();

		for (const batchEl of this.strokeBatchEls.splice(0)) {
			batchEl.remove();
		}

		for (const rasterEl of this.strokeRasterEls.splice(0)) {
			rasterEl.remove();
		}

		for (const tileEl of this.strokeRasterTileEls.splice(0)) {
			tileEl.remove();
		}

		this.renderedStrokeIds = [];
		this.renderedSelectedStrokeIds = [];
		this.renderedRasterViewportKey = "";
		this.lastRenderedBatchEl = null;
		this.lastRenderedBatchKey = null;
	}

	private cancelPendingRasterRenders(): void {
		this.rasterRenderGeneration++;

		for (const frameId of this.rasterRenderFrameIds) {
			window.cancelAnimationFrame(frameId);
		}

		this.rasterRenderFrameIds.clear();
	}

	private requestRasterRenderFrame(callback: FrameRequestCallback): void {
		const frameId = window.requestAnimationFrame((timestamp) => {
			this.rasterRenderFrameIds.delete(frameId);
			callback(timestamp);
		});

		this.rasterRenderFrameIds.add(frameId);
	}

	private cancelPendingRasterTileRenders(): void {
		this.rasterTileRenderGeneration++;

		if (this.rasterTileSetupFrameId !== null) {
			window.cancelAnimationFrame(this.rasterTileSetupFrameId);
			this.rasterTileSetupFrameId = null;
		}

		if (this.rasterTileRenderFrameId !== null) {
			window.cancelAnimationFrame(this.rasterTileRenderFrameId);
			this.rasterTileRenderFrameId = null;
		}

		for (const job of this.rasterTileSetupJobs.splice(0)) {
			this.cancelRasterTileSetupJob(job);
		}

		for (const job of this.rasterTileRenderJobs.splice(0)) {
			if (job.context) {
				this.resetRasterCanvasContext(job.context);
			}

			job.record.isRendering = false;
		}
	}

	private clearRasterTileCache(): void {
		this.cancelPendingRasterTileRenders();

		for (const record of this.rasterTileCache.values()) {
			record.foreignObjectEl.remove();
		}

		this.rasterTileCache.clear();
		this.strokeRasterTileEls.length = 0;
	}

private invalidateRasterTilesForStroke(stroke: CanvasStroke): void {
	this.invalidateRasterTilesForStrokeGeometries([{
		bounds: this.getStrokeBounds(stroke),
		strokeWidth: stroke.width,
	}]);
}

private invalidateRasterTilesForStrokeGeometries(geometries: readonly RasterTileInvalidationGeometry[]): void {
	if (this.rasterTileCache.size === 0) {
		return;
	}

	const invalidationBounds = geometries
		.map((geometry) => geometry.bounds
			? getStrokeSpatialIndexBounds(geometry.bounds, geometry.strokeWidth)
			: null)
		.filter(isPresent);

	if (invalidationBounds.length === 0) {
		return;
	}

	if (this.hasPendingRasterTileWork()) {
		this.clearRasterTileCache();
		return;
	}

	for (const [key, record] of Array.from(this.rasterTileCache.entries())) {
		if (!doRasterTileBoundsIntersectAny(record.bounds, invalidationBounds)) {
			continue;
		}

		record.foreignObjectEl.remove();
		this.rasterTileCache.delete(key);
		removeItemInPlace(this.strokeRasterTileEls, record.foreignObjectEl);
	}
}

private hasPendingRasterTileWork(): boolean {
	return this.rasterTileSetupJobs.length > 0
		|| this.rasterTileRenderJobs.length > 0
		|| this.rasterTileSetupFrameId !== null
		|| this.rasterTileRenderFrameId !== null;
}

	private scheduleRasterTileSetupQueue(): void {
		if (this.rasterTileSetupFrameId !== null || this.rasterTileSetupJobs.length === 0) {
			return;
		}

		this.rasterTileSetupFrameId = window.requestAnimationFrame(() => this.processRasterTileSetupQueue());
	}

	private processRasterTileSetupQueue(): void {
		this.rasterTileSetupFrameId = null;
		const frameStartTime = performance.now();
		let checkedStrokeCount = 0;

		while (this.rasterTileSetupJobs.length > 0) {
			const job = this.rasterTileSetupJobs[0];

			if (!job) {
				break;
			}

			if (job.renderGeneration !== this.rasterTileRenderGeneration) {
				this.cancelRasterTileSetupJob(job);
				this.rasterTileSetupJobs.shift();
				continue;
			}

			while (job.strokeIndex < this.drawingData.strokes.length) {
				const stroke = this.drawingData.strokes[job.strokeIndex++];

				if (stroke) {
					this.addStrokeToRasterTileSetupJob(job, stroke);
				}

				checkedStrokeCount++;

				if (checkedStrokeCount >= RASTER_TILE_SETUP_TIME_CHECK_INTERVAL) {
					checkedStrokeCount = 0;

					if (performance.now() - frameStartTime >= RASTER_TILE_SETUP_FRAME_BUDGET_MS) {
						this.scheduleRasterTileSetupQueue();
						return;
					}
				}
			}

			this.finishRasterTileSetupJob(job);
			this.rasterTileSetupJobs.shift();
		}

		this.scheduleRasterTileSetupQueue();
	}

	private addStrokeToRasterTileSetupJob(job: RasterTileSetupJob, stroke: CanvasStroke): void {
		if (stroke.id === this.activeStroke?.id) {
			return;
		}

		const bounds = this.getStrokeBounds(stroke);

		if (!bounds) {
			return;
		}

		const spatialBounds = getStrokeSpatialIndexBounds(bounds, stroke.width);

		if (!doBoundsIntersect(job.rasterBounds, spatialBounds)
			|| !shouldRenderStrokeAtLevelOfDetail(spatialBounds, job.screenScale, false)) {
			return;
		}

		const candidateRange = getRasterTileRange(spatialBounds, job.tileWorldSize);

		for (let tileY = Math.max(candidateRange.minTileY, job.range.minTileY); tileY <= Math.min(candidateRange.maxTileY, job.range.maxTileY); tileY++) {
			const rowOffset = (tileY - job.range.minTileY) * job.columnCount;

			for (let tileX = Math.max(candidateRange.minTileX, job.range.minTileX); tileX <= Math.min(candidateRange.maxTileX, job.range.maxTileX); tileX++) {
				const entryIndex = rowOffset + tileX - job.range.minTileX;
				const entry = job.entries[entryIndex];
				const record = job.records[entryIndex];

				if (entry?.tileX === tileX
					&& entry.tileY === tileY
					&& record?.setupGeneration === job.renderGeneration
					&& record.isSettingUp
					&& !record.isSetupComplete
					&& doBoundsIntersect(spatialBounds, entry.bounds)) {
					record.strokeIds.push(stroke.id);
				}
			}
		}
	}

	private finishRasterTileSetupJob(job: RasterTileSetupJob): void {
		for (const record of new Set(job.records)) {
			if (record.setupGeneration !== job.renderGeneration) {
				continue;
			}

			record.isSettingUp = false;
			record.setupGeneration = null;

			if (job.renderGeneration !== this.rasterTileRenderGeneration || this.rasterTileCache.get(record.key) !== record) {
				record.strokeIds = [];
				record.strokeCount = 0;
				record.foreignObjectEl.dataset.strokeCount = "0";
				continue;
			}

			record.isSetupComplete = true;
			record.strokeCount = record.strokeIds.length;
			record.foreignObjectEl.dataset.strokeCount = record.strokeCount.toString();
			record.isRendered = record.strokeIds.length === 0;

			this.enqueueRasterTileRender(record);
		}
	}

	private cancelRasterTileSetupJob(job: RasterTileSetupJob): void {
		for (const record of new Set(job.records)) {
			if (record.setupGeneration !== job.renderGeneration) {
				continue;
			}

			record.isSettingUp = false;
			record.setupGeneration = null;

			if (!record.isSetupComplete) {
				record.strokeIds = [];
				record.strokeCount = 0;
				record.foreignObjectEl.dataset.strokeCount = "0";
				record.isRendered = false;
			}
		}
	}

	private scheduleRasterTileRenderQueue(): void {
		if (this.rasterTileRenderFrameId !== null || this.rasterTileRenderJobs.length === 0) {
			return;
		}

		this.rasterTileRenderFrameId = window.requestAnimationFrame(() => this.processRasterTileRenderQueue());
	}

	private processRasterTileRenderQueue(): void {
		this.rasterTileRenderFrameId = null;
		const frameStartTime = performance.now();
		let checkedStrokeCount = 0;

		while (this.rasterTileRenderJobs.length > 0) {
			const job = this.rasterTileRenderJobs[0];

			if (!job) {
				break;
			}

			if (job.renderGeneration !== this.rasterTileRenderGeneration) {
				this.finishRasterTileRenderJob(job);
				this.rasterTileRenderJobs.shift();
				continue;
			}

			if (!job.context) {
				job.context = this.prepareRasterCanvasContext(job.record.canvasEl, job.record.bounds, job.rasterScale);

				if (!job.context) {
					job.record.isRendering = false;
					this.rasterTileRenderJobs.shift();
					continue;
				}
			}

			while (job.strokeIndex < job.record.strokeIds.length) {
				const strokeId = job.record.strokeIds[job.strokeIndex++];

				if (strokeId) {
					const stroke = this.findStroke(strokeId);

					if (stroke) {
						job.currentFilter = this.drawStrokeOnPreparedRasterCanvas(job.context, stroke, job.currentFilter);
					}
				}

				checkedStrokeCount++;

				if (checkedStrokeCount >= RASTER_RENDER_TIME_CHECK_INTERVAL) {
					checkedStrokeCount = 0;

					if (performance.now() - frameStartTime >= RASTER_RENDER_FRAME_BUDGET_MS) {
						this.scheduleRasterTileRenderQueue();
						return;
					}
				}
			}

			this.finishRasterTileRenderJob(job);
			this.rasterTileRenderJobs.shift();
		}

		this.scheduleRasterTileRenderQueue();
	}

	private finishRasterTileRenderJob(job: RasterTileRenderJob): void {
		if (job.context) {
			this.resetRasterCanvasContext(job.context);
			job.context = null;
		}

		job.record.isRendering = false;
		job.record.isRendered = job.renderGeneration === this.rasterTileRenderGeneration;
	}

	private getVisibleStrokeIds(): string[] {
		const viewportBounds = this.getRenderViewportBounds();

		if (!viewportBounds) {
			return this.drawingData.strokes
				.map((stroke) => stroke.id)
				.filter((strokeId) => strokeId !== this.activeStroke?.id);
		}

		const renderBounds = expandStrokeRenderViewportBounds(viewportBounds);
		const visibleStrokeIds: string[] = [];
		const screenScale = this.getCanvasScreenScale();

		for (const strokeId of this.strokeSpatialIndex.queryBounds(renderBounds, "ascending")) {
			if (strokeId === this.activeStroke?.id) {
				continue;
			}

			const stroke = this.findStroke(strokeId);
			const bounds = stroke ? this.getStrokeBounds(stroke) : null;

			if (!stroke || !bounds) {
				continue;
			}

			if (shouldRenderStrokeAtLevelOfDetail(
				getStrokeSpatialIndexBounds(bounds, stroke.width),
				screenScale,
				this.selectedStrokeIds.has(strokeId),
			)) {
				visibleStrokeIds.push(strokeId);
			}
		}

		return visibleStrokeIds;
	}

	private shouldRenderStroke(stroke: CanvasStroke): boolean {
		if (stroke.id === this.activeStroke?.id) {
			return false;
		}

		const viewportBounds = this.getRenderViewportBounds();

		if (!viewportBounds) {
			return true;
		}

		const bounds = this.getStrokeBounds(stroke);

		if (!bounds) {
			return false;
		}

		const spatialBounds = getStrokeSpatialIndexBounds(bounds, stroke.width);

		if (!shouldRenderStrokeAtLevelOfDetail(
			spatialBounds,
			this.getCanvasScreenScale(),
			this.selectedStrokeIds.has(stroke.id),
		)) {
			return false;
		}

		return filterVisibleStrokeIds(
			[stroke.id],
			expandStrokeRenderViewportBounds(viewportBounds),
			() => spatialBounds,
		).length > 0;
	}

	private getRenderViewportBounds(): StrokeBounds | null {
		const nativeCanvas = this.getNativeCanvas();
		const nativeViewportBounds = nativeCanvas?.getViewportBBox?.();

		if (nativeViewportBounds && isFiniteBounds(nativeViewportBounds)) {
			return nativeViewportBounds;
		}

		const calculatedNativeViewportBounds = getNativeCanvasViewportBounds(nativeCanvas);

		if (calculatedNativeViewportBounds) {
			return calculatedNativeViewportBounds;
		}

		return this.getSvgScreenViewportBounds();
	}

	private syncRenderLayerSize(): void {
		if (!this.svgEl) {
			return;
		}

		const viewportBounds = this.getRenderViewportBounds();

		if (!viewportBounds) {
			return;
		}

		const width = viewportBounds.maxX - viewportBounds.minX;
		const height = viewportBounds.maxY - viewportBounds.minY;

		if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) {
			return;
		}

		const widthPx = `${width}px`;
		const heightPx = `${height}px`;

		if (this.svgEl.style.width !== widthPx) {
			this.svgEl.style.width = widthPx;
		}

		if (this.svgEl.style.height !== heightPx) {
			this.svgEl.style.height = heightPx;
		}
	}

	private getSvgScreenViewportBounds(): StrokeBounds | null {
		if (!this.svgEl) {
			return null;
		}

		const matrix = this.svgEl.getScreenCTM();

		if (!matrix) {
			return null;
		}

		const rect = this.svgEl.getBoundingClientRect();
		const inverseMatrix = matrix.inverse();
		const point = this.svgEl.createSVGPoint();
		const corners = [
			{x: rect.left, y: rect.top},
			{x: rect.right, y: rect.top},
			{x: rect.left, y: rect.bottom},
			{x: rect.right, y: rect.bottom},
		].map((corner) => {
			point.x = corner.x;
			point.y = corner.y;
			return point.matrixTransform(inverseMatrix);
		});

		return {
			minX: Math.min(...corners.map((corner) => corner.x)),
			minY: Math.min(...corners.map((corner) => corner.y)),
			maxX: Math.max(...corners.map((corner) => corner.x)),
			maxY: Math.max(...corners.map((corner) => corner.y)),
		};
	}

	private getStrokeRenderAnchor(): ChildNode | null {
		if (this.activeStrokeGroupEl?.isConnected) {
			return this.activeStrokeGroupEl;
		}

		if (this.selectionBoxEl?.isConnected) {
			return this.selectionBoxEl;
		}

		return this.selectionHandleEls.find((handleEl) => handleEl.isConnected) ?? null;
	}

	private getTiledRasterRenderRequest(): TiledRasterRenderRequest | null {
		const viewportBounds = this.getRenderViewportBounds();

		if (!viewportBounds || this.selectedStrokeIds.size > 0) {
			return null;
		}

		if (!this.hasTiledRasterStrokeCount(viewportBounds)) {
			return null;
		}

		const entries = this.getRasterTileEntriesForViewport(viewportBounds);

		if (entries.length === 0) {
			return null;
		}

		return {
			viewportBounds,
			entries,
			rasterViewportKey: this.getTiledRasterViewportKeyForEntries(entries),
		};
	}

	private hasTiledRasterStrokeCount(viewportBounds: StrokeBounds): boolean {
		const screenScale = this.getCanvasScreenScale();
		const rasterBounds = expandRasterRenderViewportBounds(viewportBounds, screenScale);
		let visibleStrokeCount = 0;

		this.strokeSpatialIndex.forEachBounds(rasterBounds, (strokeId) => {
			if (strokeId === this.activeStroke?.id) {
				return;
			}

			const stroke = this.findStroke(strokeId);
			const bounds = stroke ? this.getStrokeBounds(stroke) : null;

			if (!stroke || !bounds) {
				return;
			}

			if (shouldRenderStrokeAtLevelOfDetail(
				getStrokeSpatialIndexBounds(bounds, stroke.width),
				screenScale,
				false,
			)) {
				visibleStrokeCount++;
			}

			return visibleStrokeCount <= TILED_RASTER_CACHE_STROKE_THRESHOLD;
		});

		return shouldUseTiledRasterCache(visibleStrokeCount, false);
	}

	private createStrokeRenderFragment(visibleStrokeIds: readonly string[]): {fragment: DocumentFragment; rasterViewportKey: string} {
		const viewportBounds = this.getRenderViewportBounds();
		const shouldRasterize = viewportBounds ? this.shouldRasterizeVisibleStrokes(visibleStrokeIds) : false;


		if (viewportBounds && shouldRasterize) {
			return {
				fragment: this.createStrokeRasterRenderFragment(visibleStrokeIds, viewportBounds),
				rasterViewportKey: this.getRasterViewportKey(viewportBounds),
			};
		}

		const renderItems = getStrokeRenderItems(visibleStrokeIds.map((strokeId) => {
			const stroke = this.findStroke(strokeId);

			return {
				id: strokeId,
				batchKey: stroke ? this.getStrokeRenderBatchKey(stroke) : null,
				isSelected: this.selectedStrokeIds.has(strokeId),
			};
		}));

		return {
			fragment: this.createStrokeSvgRenderFragment(renderItems),
			rasterViewportKey: "",
		};
	}

	private shouldRasterizeVisibleStrokes(visibleStrokeIds: readonly string[]): boolean {
		let estimatedSvgElementCount = 0;
		let pendingBatchKey: string | null = null;
		let hasPendingBatch = false;

		const flushPendingBatch = (): boolean => {
			if (!hasPendingBatch) {
				return false;
			}

			estimatedSvgElementCount++;
			pendingBatchKey = null;
			hasPendingBatch = false;
			return shouldUseRasterStrokeRenderer(estimatedSvgElementCount);
		};

		for (const strokeId of visibleStrokeIds) {
			const stroke = this.findStroke(strokeId);
			const batchKey = stroke && !this.selectedStrokeIds.has(strokeId)
				? this.getStrokeRenderBatchKey(stroke)
				: null;

			if (batchKey === null) {
				if (flushPendingBatch()) {
					return true;
				}

				estimatedSvgElementCount++;

				if (shouldUseRasterStrokeRenderer(estimatedSvgElementCount)) {
					return true;
				}

				continue;
			}

			if (pendingBatchKey !== null && pendingBatchKey !== batchKey && flushPendingBatch()) {
				return true;
			}

			pendingBatchKey = batchKey;
			hasPendingBatch = true;
		}

		return flushPendingBatch() || shouldUseRasterStrokeRenderer(estimatedSvgElementCount);
	}

	private createStrokeSvgRenderFragment(renderItems: ReturnType<typeof getStrokeRenderItems>): DocumentFragment {
		const fragment = activeDocument.createDocumentFragment();
		let lastBatchEl: SVGPathElement | null = null;
		let lastBatchKey: string | null = null;

		for (const item of renderItems) {
			if (item.type === "single") {
				const stroke = this.findStroke(item.strokeId);

				if (stroke) {
					fragment.appendChild(this.createStrokeGroupEl(stroke));
					lastBatchEl = null;
					lastBatchKey = null;
				}

				continue;
			}

			const strokes = item.strokeIds
				.map((strokeId) => this.findStroke(strokeId))
				.filter(isPresent);

			if (strokes.length === 0) {
				continue;
			}

			const firstStroke = strokes[0];

			if (strokes.length === 1 && firstStroke) {
				fragment.appendChild(this.createStrokeGroupEl(firstStroke));
				lastBatchEl = null;
				lastBatchKey = null;
				continue;
			}

			const batchEl = this.createStrokeBatchPathEl(strokes);
			fragment.appendChild(batchEl);
			lastBatchEl = batchEl;
			lastBatchKey = item.batchKey;
		}

		this.lastRenderedBatchEl = lastBatchEl;
		this.lastRenderedBatchKey = lastBatchKey;
		return fragment;
	}

	private createStrokeTiledRasterRenderFragment(request: TiledRasterRenderRequest): DocumentFragment {
		const fragment = activeDocument.createDocumentFragment();
		const visibleTileKeys = new Set<string>();
		const records: RasterTileCacheRecord[] = [];
		const recordsNeedingSetup: RasterTileCacheRecord[] = [];

		for (const entry of request.entries) {
			let record = this.rasterTileCache.get(entry.key);

			if (!record) {
				record = this.createRasterTileCacheRecord(entry, [], false);
				this.rasterTileCache.set(record.key, record);
			}

			if (!record.isSetupComplete && !record.isSettingUp) {
				recordsNeedingSetup.push(record);
			}

			records.push(record);
			record.lastUsedAt = ++this.rasterTileUsageCounter;
			visibleTileKeys.add(record.key);
			fragment.appendChild(record.foreignObjectEl);
			this.strokeRasterTileEls.push(record.foreignObjectEl);
		}

		this.setupRasterTileRecords(request, records, recordsNeedingSetup);
		this.evictRasterTileCache(visibleTileKeys);
		return fragment;
	}

	private setupRasterTileRecords(
		request: TiledRasterRenderRequest,
		records: readonly RasterTileCacheRecord[],
		recordsNeedingSetup: readonly RasterTileCacheRecord[],
	): void {
		if (recordsNeedingSetup.length === 0) {
			return;
		}

		if (recordsNeedingSetup.length === request.entries.length) {
			this.enqueueRasterTileSetup(request, records);
			return;
		}

		for (const record of recordsNeedingSetup) {
			this.completeRasterTileSetupRecord(record, this.getRasterTileStrokeIds(record.bounds));
		}
	}

	private enqueueRasterTileSetup(
		request: TiledRasterRenderRequest,
		records: readonly RasterTileCacheRecord[],
	): void {
		const firstEntry = request.entries[0];

		if (!firstEntry) {
			return;
		}

		const tileWorldSize = firstEntry.bounds.maxX - firstEntry.bounds.minX;

		if (!Number.isFinite(tileWorldSize) || tileWorldSize <= 0) {
			return;
		}

		const range = getRasterTileEntriesRange(request.entries);
		const columnCount = range.maxTileX - range.minTileX + 1;

		if (!Number.isFinite(columnCount) || columnCount <= 0) {
			return;
		}

		for (const record of records) {
			if (record.isSetupComplete || record.isSettingUp) {
				continue;
			}

			record.strokeIds = [];
			record.strokeCount = 0;
			record.foreignObjectEl.dataset.strokeCount = "0";
			record.isRendered = false;
			record.isRendering = false;
			record.isSettingUp = true;
			record.setupGeneration = this.rasterTileRenderGeneration;
		}

		this.rasterTileSetupJobs.push({
			entries: [...request.entries],
			records: [...records],
			range,
			columnCount,
			tileWorldSize,
			rasterBounds: expandRasterRenderViewportBounds(request.viewportBounds, this.getCanvasScreenScale()),
			screenScale: this.getCanvasScreenScale(),
			strokeIndex: 0,
			renderGeneration: this.rasterTileRenderGeneration,
		});
		this.scheduleRasterTileSetupQueue();
	}

	private getRasterTileEntriesForViewport(viewportBounds: StrokeBounds): RasterTileEntry[] {
		const screenScale = this.getCanvasScreenScale();
		const rasterScale = this.getRasterBitmapScale();
		const tileWorldSize = getRasterTileWorldSize(screenScale);
		const rasterBounds = expandRasterRenderViewportBounds(viewportBounds, screenScale);
		return getRasterTileEntries(rasterBounds, tileWorldSize, rasterScale);
	}

	private getTiledRasterViewportKey(viewportBounds: StrokeBounds | null): string {
		return viewportBounds ? this.getTiledRasterViewportKeyForEntries(this.getRasterTileEntriesForViewport(viewportBounds)) : "";
	}

	private getTiledRasterViewportKeyForEntries(entries: readonly RasterTileEntry[]): string {
		const firstEntry = entries[0];
		const lastEntry = entries[entries.length - 1];

		if (!firstEntry || !lastEntry) {
			return "";
		}

		return ["tiles", firstEntry.key, lastEntry.key, entries.length].join("|");
	}


	private createRasterTileCacheRecord(
		entry: RasterTileEntry,
		strokeIds: readonly string[],
		isSetupComplete = true,
	): RasterTileCacheRecord {
		const foreignObjectEl = activeDocument.createElementNS(SVG_NS, "foreignObject");
		const canvasEl = activeDocument.createElementNS(XHTML_NS, "canvas") as HTMLCanvasElement;
		const width = Math.max(1, entry.bounds.maxX - entry.bounds.minX);
		const height = Math.max(1, entry.bounds.maxY - entry.bounds.minY);
		const rasterScale = this.getRasterBitmapScale();
		const tileStrokeIds = [...strokeIds];

		foreignObjectEl.classList.add("draw-in-canvas-stroke-raster", "draw-in-canvas-stroke-raster-tile");
		foreignObjectEl.setAttribute("x", roundCoordinate(entry.bounds.minX).toString());
		foreignObjectEl.setAttribute("y", roundCoordinate(entry.bounds.minY).toString());
		foreignObjectEl.setAttribute("width", roundCoordinate(width).toString());
		foreignObjectEl.setAttribute("height", roundCoordinate(height).toString());
		foreignObjectEl.setAttribute("pointer-events", "none");
		foreignObjectEl.dataset.tileKey = entry.key;
		foreignObjectEl.dataset.strokeCount = tileStrokeIds.length.toString();

		canvasEl.classList.add("draw-in-canvas-stroke-raster-canvas");
		canvasEl.width = Math.max(1, Math.ceil(width * rasterScale));
		canvasEl.height = Math.max(1, Math.ceil(height * rasterScale));
		canvasEl.setAttribute("aria-hidden", "true");
		foreignObjectEl.appendChild(canvasEl);

		return {
			key: entry.key,
			foreignObjectEl,
			canvasEl,
			bounds: entry.bounds,
			strokeIds: tileStrokeIds,
			strokeCount: tileStrokeIds.length,
			lastUsedAt: ++this.rasterTileUsageCounter,
			isSetupComplete,
			isSettingUp: false,
			setupGeneration: null,
			isRendered: isSetupComplete && tileStrokeIds.length === 0,
			isRendering: false,
		};
	}

	private completeRasterTileSetupRecord(record: RasterTileCacheRecord, strokeIds: readonly string[]): void {
		record.strokeIds = [...strokeIds];
		record.strokeCount = record.strokeIds.length;
		record.foreignObjectEl.dataset.strokeCount = record.strokeCount.toString();
		record.isSetupComplete = true;
		record.isSettingUp = false;
		record.setupGeneration = null;
		record.isRendered = record.strokeIds.length === 0;
		this.enqueueRasterTileRender(record);
	}

	private getRasterTileStrokeIds(bounds: StrokeBounds): string[] {
		const screenScale = this.getCanvasScreenScale();

		return this.strokeSpatialIndex.queryBounds(bounds, "ascending")
			.filter((strokeId) => {
				if (strokeId === this.activeStroke?.id) {
					return false;
				}

				const stroke = this.findStroke(strokeId);
				const strokeBounds = stroke ? this.getStrokeBounds(stroke) : null;

				return Boolean(stroke && strokeBounds && shouldRenderStrokeAtLevelOfDetail(
					getStrokeSpatialIndexBounds(strokeBounds, stroke.width),
					screenScale,
					false,
				));
			});
	}

	private enqueueRasterTileRender(record: RasterTileCacheRecord): void {
		if (!record.isSetupComplete || record.isRendered || record.isRendering || record.strokeIds.length === 0) {
			return;
		}

		record.isRendering = true;
		this.rasterTileRenderJobs.push({
			record,
			strokeIndex: 0,
			currentFilter: "none",
			rasterScale: this.getRasterBitmapScale(),
			renderGeneration: this.rasterTileRenderGeneration,
			context: null,
		});
		this.scheduleRasterTileRenderQueue();
	}

	private evictRasterTileCache(visibleTileKeys: ReadonlySet<string>): void {
		if (this.rasterTileCache.size <= MAX_RASTER_TILE_CACHE_TILES) {
			return;
		}

		const removableRecords = Array.from(this.rasterTileCache.values())
			.filter((record) => !visibleTileKeys.has(record.key) && !record.isRendering && !record.isSettingUp)
			.sort((a, b) => a.lastUsedAt - b.lastUsedAt);

		for (const record of removableRecords) {
			if (this.rasterTileCache.size <= MAX_RASTER_TILE_CACHE_TILES) {
				break;
			}

			record.foreignObjectEl.remove();
			this.rasterTileCache.delete(record.key);
		}
	}

	private createStrokeRasterRenderFragment(visibleStrokeIds: readonly string[], viewportBounds: StrokeBounds): DocumentFragment {
		const fragment = activeDocument.createDocumentFragment();
		const rasterBounds = expandRasterRenderViewportBounds(viewportBounds, this.getCanvasScreenScale());
		const renderPlan = getStrokeRasterRenderPlan(visibleStrokeIds.map((strokeId) => ({
			id: strokeId,
			isSelected: this.selectedStrokeIds.has(strokeId),
		})));

		for (const item of renderPlan) {
			if (item.type === "single") {
				const stroke = this.findStroke(item.strokeId);

				if (stroke) {
					fragment.appendChild(this.createStrokeGroupEl(stroke));
				}

				continue;
			}

			const strokes = item.strokeIds
				.map((strokeId) => this.findStroke(strokeId))
				.filter(isPresent);

			if (strokes.length > 0) {
				fragment.appendChild(this.createStrokeRasterForeignObjectEl(strokes, rasterBounds));
			}
		}

		return fragment;
	}

	private getRasterViewportKey(viewportBounds: StrokeBounds | null): string {
		if (!viewportBounds) {
			return "";
		}

		const rasterBounds = expandRasterRenderViewportBounds(viewportBounds, this.getCanvasScreenScale());
		return [
			roundCoordinate(rasterBounds.minX),
			roundCoordinate(rasterBounds.minY),
			roundCoordinate(rasterBounds.maxX),
			roundCoordinate(rasterBounds.maxY),
			roundCoordinate(this.getRasterBitmapScale()),
		].join("|");
	}

	private createStrokeRasterForeignObjectEl(strokes: readonly CanvasStroke[], bounds: StrokeBounds): SVGForeignObjectElement {
		const foreignObjectEl = activeDocument.createElementNS(SVG_NS, "foreignObject");
		const canvasEl = activeDocument.createElementNS(XHTML_NS, "canvas") as HTMLCanvasElement;
		const width = Math.max(1, bounds.maxX - bounds.minX);
		const height = Math.max(1, bounds.maxY - bounds.minY);
		const rasterScale = this.getRasterBitmapScale();

		foreignObjectEl.classList.add("draw-in-canvas-stroke-raster");
		foreignObjectEl.setAttribute("x", roundCoordinate(bounds.minX).toString());
		foreignObjectEl.setAttribute("y", roundCoordinate(bounds.minY).toString());
		foreignObjectEl.setAttribute("width", roundCoordinate(width).toString());
		foreignObjectEl.setAttribute("height", roundCoordinate(height).toString());
		foreignObjectEl.setAttribute("pointer-events", "none");
		foreignObjectEl.dataset.strokeCount = strokes.length.toString();

		canvasEl.classList.add("draw-in-canvas-stroke-raster-canvas");
		canvasEl.width = Math.max(1, Math.ceil(width * rasterScale));
		canvasEl.height = Math.max(1, Math.ceil(height * rasterScale));
		canvasEl.setAttribute("aria-hidden", "true");
		foreignObjectEl.appendChild(canvasEl);

		const renderGeneration = this.rasterRenderGeneration;

		if (shouldUseChunkedRasterStrokeRenderer(strokes.length)) {
			this.renderStrokesToRasterCanvasChunked(canvasEl, bounds, strokes, rasterScale, renderGeneration);
		} else {
			this.renderStrokesToRasterCanvas(canvasEl, bounds, strokes, rasterScale);
		}
		this.strokeRasterEls.push(foreignObjectEl);
		return foreignObjectEl;
	}

	private getRasterBitmapScale(): number {
		return getRasterDevicePixelRatio(window.devicePixelRatio) * this.getCanvasScreenScale();
	}

	private renderStrokesToRasterCanvas(
		canvasEl: HTMLCanvasElement,
		bounds: StrokeBounds,
		strokes: readonly CanvasStroke[],
		rasterScale: number,
	): void {
		const context = this.prepareRasterCanvasContext(canvasEl, bounds, rasterScale);

		if (!context) {
			return;
		}

		let currentFilter = "none";

		for (const stroke of strokes) {
			currentFilter = this.drawStrokeOnPreparedRasterCanvas(context, stroke, currentFilter);
		}

		this.resetRasterCanvasContext(context);
	}

	private renderStrokesToRasterCanvasChunked(
		canvasEl: HTMLCanvasElement,
		bounds: StrokeBounds,
		strokes: readonly CanvasStroke[],
		rasterScale: number,
		renderGeneration: number,
	): void {
		const context = this.prepareRasterCanvasContext(canvasEl, bounds, rasterScale);

		if (!context) {
			return;
		}

		let strokeIndex = 0;
		let currentFilter = "none";

		const drawChunk = (): void => {
			if (renderGeneration !== this.rasterRenderGeneration) {
				this.resetRasterCanvasContext(context);
				return;
			}

			if (strokeIndex > 0 && !canvasEl.isConnected) {
				this.resetRasterCanvasContext(context);
				return;
			}

			const chunkStartTime = performance.now();
			let checkedStrokeCount = 0;

			while (strokeIndex < strokes.length) {
				const stroke = strokes[strokeIndex++];

				if (stroke) {
					currentFilter = this.drawStrokeOnPreparedRasterCanvas(context, stroke, currentFilter);
				}

				checkedStrokeCount++;

				if (checkedStrokeCount >= RASTER_RENDER_TIME_CHECK_INTERVAL) {
					checkedStrokeCount = 0;

					if (performance.now() - chunkStartTime >= RASTER_RENDER_FRAME_BUDGET_MS) {
						this.requestRasterRenderFrame(drawChunk);
						return;
					}
				}
			}

			this.resetRasterCanvasContext(context);
		};

		drawChunk();
	}

	private prepareRasterCanvasContext(
		canvasEl: HTMLCanvasElement,
		bounds: StrokeBounds,
		rasterScale: number,
	): CanvasRenderingContext2D | null {
		const context = canvasEl.getContext("2d");

		if (!context) {
			return null;
		}

		context.setTransform(rasterScale, 0, 0, rasterScale, 0, 0);
		context.clearRect(0, 0, bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
		context.translate(-bounds.minX, -bounds.minY);
		context.lineCap = "round";
		context.lineJoin = "round";
		context.filter = "none";

		return context;
	}

	private drawStrokeOnPreparedRasterCanvas(
		context: CanvasRenderingContext2D,
		stroke: CanvasStroke,
		currentFilter: string,
	): string {
		const blurRadius = getStrokeHardnessBlurRadius(stroke);
		const nextFilter = blurRadius > 0 ? `blur(${blurRadius}px)` : "none";

		if (nextFilter !== currentFilter) {
			context.filter = nextFilter;
		}

		this.drawStrokeOnRasterCanvas(context, stroke);
		return nextFilter;
	}

	private resetRasterCanvasContext(context: CanvasRenderingContext2D): void {
		context.setTransform(1, 0, 0, 1, 0, 0);
		context.globalAlpha = 1;
		context.filter = "none";
	}

	private drawStrokeOnRasterCanvas(context: CanvasRenderingContext2D, stroke: CanvasStroke): void {
		const hasPressure = strokeHasPressure(stroke);
		const shouldUseHandwrittenPath = this.shouldUseHandwrittenStrokePath(stroke, hasPressure);
		const opacity = normalizeStrokeOpacity(stroke.opacity) / 100;

		context.globalAlpha = shouldUseHandwrittenPath ? opacity * 0.96 : opacity;

		if (shouldUseHandwrittenPath) {
			this.drawHandwrittenStrokeOnRasterCanvas(context, stroke, hasPressure);
		} else {
			this.drawLinearStrokeOnRasterCanvas(context, stroke);
		}
	}

	private drawHandwrittenStrokeOnRasterCanvas(context: CanvasRenderingContext2D, stroke: CanvasStroke, hasPressure: boolean): void {
		if (typeof Path2D === "undefined") {
			return;
		}

		const pathCacheKey = createStrokePathCacheKey(stroke, {
			kind: "handwritten",
			settings: this.settings,
			isComplete: true,
			hasPressure,
			isStart: true,
			isEnd: true,
		});
		const path = this.strokePathCache.getRasterPath<Path2D | null>(stroke.id, pathCacheKey, () => {
			const pathData = this.strokePathCache.getPathData(
				stroke.id,
				pathCacheKey,
				() => this.createHandwrittenStrokeShapePath(stroke, true, hasPressure, true, true),
			);

			return pathData.length > 0 ? new Path2D(pathData) : null;
		});

		if (!path) {
			return;
		}

		context.fillStyle = stroke.color;
		context.fill(path);
	}

	private drawLinearStrokeOnRasterCanvas(context: CanvasRenderingContext2D, stroke: CanvasStroke): void {
		const firstPoint = stroke.points[0];

		if (!firstPoint || stroke.points.length < 2) {
			return;
		}

		context.strokeStyle = stroke.color;
		context.lineWidth = stroke.width;
		context.beginPath();
		context.moveTo(firstPoint.x, firstPoint.y);

		for (let index = 1; index < stroke.points.length; index++) {
			const point = stroke.points[index];

			if (point) {
				context.lineTo(point.x, point.y);
			}
		}

		context.stroke();
	}

	private createStrokeBatchPathEl(strokes: readonly CanvasStroke[]): SVGPathElement {
		const pathEl = activeDocument.createElementNS(SVG_NS, "path");
		const firstStroke = strokes[0];

		pathEl.classList.add("draw-in-canvas-stroke", "draw-in-canvas-stroke-batch");
		pathEl.setAttribute("pointer-events", "none");
		pathEl.dataset.strokeCount = strokes.length.toString();

		if (!firstStroke) {
			return pathEl;
		}

		const hasPressure = strokeHasPressure(firstStroke);
		const shouldUseHandwrittenPath = this.shouldUseHandwrittenStrokePath(firstStroke, hasPressure);
		const pathData = strokes
			.map((stroke) => this.getStrokeRenderPathData(stroke, true))
			.filter((path) => path.length > 0)
			.join(" ");

		pathEl.classList.toggle("mod-handwritten", shouldUseHandwrittenPath);
		pathEl.setAttribute("opacity", formatStrokeOpacityRatio(firstStroke.opacity));
		this.applyStrokeHardness(pathEl, firstStroke);
		pathEl.setAttribute("d", pathData);

		if (shouldUseHandwrittenPath) {
			pathEl.setAttribute("fill", firstStroke.color);
			pathEl.setAttribute("stroke", "none");
			pathEl.removeAttribute("stroke-width");
			pathEl.removeAttribute("stroke-linecap");
			pathEl.removeAttribute("stroke-linejoin");
		} else {
			pathEl.setAttribute("stroke", firstStroke.color);
			pathEl.setAttribute("stroke-width", firstStroke.width.toString());
			pathEl.setAttribute("fill", "none");
			pathEl.setAttribute("stroke-linecap", "round");
			pathEl.setAttribute("stroke-linejoin", "round");
		}

		this.strokeBatchEls.push(pathEl);
		return pathEl;
	}

	private getStrokeRenderBatchKey(stroke: CanvasStroke): string | null {
		const hasPressure = strokeHasPressure(stroke);
		return getStrokeRenderBatchKeyForStyle({
			kind: this.shouldUseHandwrittenStrokePath(stroke, hasPressure) ? "handwritten" : "linear",
			color: stroke.color,
			opacity: formatStrokeOpacityRatio(stroke.opacity),
			blurRadius: getStrokeHardnessBlurRadius(stroke),
			width: stroke.width,
		});
	}

	private getStrokeRenderPathData(stroke: CanvasStroke, isComplete: boolean): string {
		const hasPressure = strokeHasPressure(stroke);
		return this.shouldUseHandwrittenStrokePath(stroke, hasPressure)
			? this.getHandwrittenStrokeShapePath(stroke, isComplete, hasPressure)
			: this.getStrokeCenterPath(stroke);
	}

	private createStrokeGroupEl(stroke: CanvasStroke): SVGGElement {
		const groupEl = activeDocument.createElementNS(SVG_NS, "g");
		groupEl.classList.add("draw-in-canvas-stroke-wrapper");
		groupEl.classList.toggle("is-selected", this.selectedStrokeIds.has(stroke.id));
		groupEl.dataset.strokeId = stroke.id;

		// Hit testing uses the spatial index plus geometry checks; avoid a second transparent SVG path per stroke.
		groupEl.appendChild(this.createPathEl(stroke));
		this.strokeGroupById.set(stroke.id, groupEl);
		return groupEl;
	}

	private createPathEl(stroke: CanvasStroke, isComplete = true): SVGPathElement {
		const pathEl = activeDocument.createElementNS(SVG_NS, "path");
		pathEl.classList.add("draw-in-canvas-stroke");
		this.updateVisibleStrokePathEl(pathEl, stroke, isComplete);
		return pathEl;
	}

	private updateVisibleStrokePathEl(
		pathEl: SVGPathElement,
		stroke: CanvasStroke,
		isComplete = true,
		options: StrokeRenderOptions = {},
	): void {
		const hasPressure = options.hasPressure ?? strokeHasPressure(stroke);
		const shouldUseHandwrittenPath = this.shouldUseHandwrittenStrokePath(stroke, hasPressure);
		pathEl.classList.toggle("mod-handwritten", shouldUseHandwrittenPath);
		pathEl.setAttribute("pointer-events", "none");
		pathEl.setAttribute("opacity", formatStrokeOpacityRatio(stroke.opacity));
		this.applyStrokeHardness(pathEl, stroke);

		if (shouldUseHandwrittenPath) {
			pathEl.setAttribute("d", this.getHandwrittenStrokeShapePath(stroke, isComplete, hasPressure, options));
			pathEl.setAttribute("fill", stroke.color);
			pathEl.setAttribute("stroke", "none");
			pathEl.removeAttribute("stroke-width");
			pathEl.removeAttribute("stroke-linecap");
			pathEl.removeAttribute("stroke-linejoin");
			return;
		}

		pathEl.setAttribute("d", this.getStrokeCenterPath(stroke, isComplete));
		pathEl.setAttribute("stroke", stroke.color);
		pathEl.setAttribute("stroke-width", stroke.width.toString());
		pathEl.setAttribute("fill", "none");
		pathEl.setAttribute("stroke-linecap", "round");
		pathEl.setAttribute("stroke-linejoin", "round");
	}

	private applyStrokeHardness(pathEl: SVGPathElement, stroke: CanvasStroke): void {
		const blurRadius = getStrokeHardnessBlurRadius(stroke);
		pathEl.classList.toggle("mod-soft-edge", blurRadius > 0);
		pathEl.setCssStyles({filter: blurRadius > 0 ? `blur(${blurRadius}px)` : ""});
	}


	private shouldUseHandwrittenStrokePath(stroke: CanvasStroke, hasPressure = strokeHasPressure(stroke)): boolean {
		if (!getStrokeHandwriting(stroke, this.settings).enabled && !hasPressure) {
			return false;
		}

		return shouldUseHandwrittenStrokePathForLength(getStrokePolylineLength(stroke.points), stroke.width);
	}

	private getStrokeCenterPath(stroke: CanvasStroke, useCache = true): string {
		const handwriting = getStrokeHandwriting(stroke, this.settings);

		if (!useCache) {
			return pointsToSvgPath(stroke.points, {smooth: handwriting.enabled});
		}

		const pathCacheKey = createStrokePathCacheKey(stroke, {
			kind: "linear",
			settings: this.settings,
		});

		return this.strokePathCache.getPathData(
			stroke.id,
			pathCacheKey,
			() => pointsToSvgPath(stroke.points, {smooth: handwriting.enabled}),
		);
	}

	private getHandwrittenStrokeShapePath(
		stroke: CanvasStroke,
		isComplete: boolean,
		hasPressure = strokeHasPressure(stroke),
		options: StrokeRenderOptions = {},
	): string {
		const isStart = options.isStart ?? true;
		const isEnd = options.isEnd ?? true;

		if (!isComplete || !isStart || !isEnd) {
			return this.createHandwrittenStrokeShapePath(stroke, isComplete, hasPressure, isStart, isEnd);
		}

		const pathCacheKey = createStrokePathCacheKey(stroke, {
			kind: "handwritten",
			settings: this.settings,
			isComplete,
			hasPressure,
			isStart,
			isEnd,
		});

		return this.strokePathCache.getPathData(
			stroke.id,
			pathCacheKey,
			() => this.createHandwrittenStrokeShapePath(stroke, isComplete, hasPressure, isStart, isEnd),
		);
	}

	private createHandwrittenStrokeShapePath(
		stroke: CanvasStroke,
		isComplete: boolean,
		hasPressure: boolean,
		isStart: boolean,
		isEnd: boolean,
	): string {
		const handwriting = getStrokeHandwriting(stroke, this.settings);
		const outlinePoints = getStroke(stroke.points, {
			size: stroke.width,
			thinning: handwriting.thinning,
			streamline: handwriting.streamline,
			smoothing: handwriting.smoothing,
			simulatePressure: !hasPressure,
			start: {
				cap: isStart && handwriting.taperStart === 0,
				taper: isStart ? handwriting.taperStart : 0,
			},
			end: {
				cap: isEnd && handwriting.taperEnd === 0,
				taper: isEnd ? handwriting.taperEnd : 0,
			},
			last: isComplete && isEnd,
		});

		return getSvgPathFromStroke(outlinePoints);
	}

	private forwardTouchEventToNativeCanvas(event: PointerEvent): void {
		event.preventDefault();
		event.stopPropagation();

		const canvasEl = this.captureParentEl?.querySelector(".canvas");

		if (!canvasEl) {
			return;
		}

		const forwardedEvent = new PointerEvent(event.type, {
			pointerId: event.pointerId,
			pointerType: event.pointerType,
			clientX: event.clientX,
			clientY: event.clientY,
			screenX: event.screenX,
			screenY: event.screenY,
			button: event.button,
			buttons: event.buttons,
			pressure: event.pressure,
			isPrimary: event.isPrimary,
			bubbles: true,
			cancelable: true,
		});
		canvasEl.dispatchEvent(forwardedEvent);
	}

	private shouldForwardTouchToNativeCanvas(event: PointerEvent): boolean {
		return event.pointerType === "touch";
	}

	private handleCaptureTouchInput(event: PointerEvent): void {
		// Finger input in drawing mode navigates the canvas instead of drawing.
		// While a pen stroke is active, touch is swallowed rather than forwarded
		// so palm contact cannot pan the canvas mid-stroke.
		if (!this.activeStroke) {
			this.forwardTouchEventToNativeCanvas(event);
			return;
		}

		event.preventDefault();
		event.stopPropagation();
	}

	private readonly handlePointerDown = (event: PointerEvent): void => {
		this.observeDrawingInputPointerType(event);

		if (this.shouldForwardTouchToNativeCanvas(event)) {
			this.handleCaptureTouchInput(event);
			return;
		}

		if (isPenEraserPointerEvent(event)) {
			return;
		}

		if (event.button !== 0 || !this.captureEl) {
			return;
		}

		if (this.shouldRejectPalmInput(event)) {
			event.preventDefault();
			event.stopPropagation();
			return;
		}

		if (this.isSpaceKeyPressed) {
			this.hidePenCursor();
			return;
		}

		this.showPenCursorFromEvent(event);
		this.mountRenderLayer();

		const point = this.clientPointToCanvasPoint(event);

		if (!point || !this.svgEl) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		trySetPointerCapture(this.captureEl, event.pointerId);

		const screenScale = this.getCanvasScreenScale();
		const stroke: CanvasStroke = {
			id: createStrokeId(),
			color: this.settings.strokeColor,
			width: getCanvasStrokeWidthForScreenPixels(this.settings.strokeWidth, screenScale),
			hardness: this.settings.strokeHardness,
			opacity: this.settings.strokeOpacity,
			handwriting: getCanvasStrokeHandwritingForScreenPixels(createStrokeHandwriting(this.settings), screenScale),
			points: [point],
			createdAt: Date.now(),
		};

		const strokeGroupEl = activeDocument.createElementNS(SVG_NS, "g");
		strokeGroupEl.classList.add("draw-in-canvas-active-stroke");
		strokeGroupEl.setAttribute("pointer-events", "none");
		strokeGroupEl.setAttribute("opacity", formatStrokeOpacityRatio(stroke.opacity));
		const activeStrokePathEl = this.createPathEl(stroke, false);
		activeStrokePathEl.removeAttribute("opacity");
		strokeGroupEl.appendChild(activeStrokePathEl);

		this.activeStroke = stroke;
		this.activeStrokeGroupEl = strokeGroupEl;
		this.activeStrokePathEl = activeStrokePathEl;
		this.activeStrokePointerId = event.pointerId;
		this.activeStrokePointerType = event.pointerType;
		this.activeStrokeHasPressure = point.pressure !== undefined;
		this.initializeActiveStrokePreviewState();
		this.addStroke(stroke);
		this.svgEl.appendChild(strokeGroupEl);
	};

	private readonly handlePointerMove = (event: PointerEvent): void => {
		this.observeDrawingInputPointerType(event);

		if (this.shouldForwardTouchToNativeCanvas(event)) {
			this.handleCaptureTouchInput(event);
			return;
		}

		this.showPenCursorFromEvent(event);

		if (this.shouldRejectPalmInput(event)) {
			event.preventDefault();
			event.stopPropagation();
			return;
		}

		if (!this.activeStroke || !this.activeStrokeGroupEl || event.pointerId !== this.activeStrokePointerId) {
			return;
		}

		if (!this.appendActiveStrokePointerPoints(event)) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.scheduleActiveStrokePreviewUpdate();
	};

	private readonly handlePointerUp = (event: PointerEvent): void => {
		this.observeDrawingInputPointerType(event);

		if (this.shouldForwardTouchToNativeCanvas(event)) {
			this.handleCaptureTouchInput(event);
			return;
		}

		if (this.shouldRejectPalmInput(event)) {
			event.preventDefault();
			event.stopPropagation();
			return;
		}

		if (!this.activeStroke || event.pointerId !== this.activeStrokePointerId) {
			if (event.type === "pointercancel") {
				this.hidePenCursor();
			}

			return;
		}

		this.appendActiveStrokePointerPoints(event);

		event.preventDefault();
		event.stopPropagation();

		if (this.captureEl?.hasPointerCapture(event.pointerId)) {
			this.captureEl.releasePointerCapture(event.pointerId);
		}

		this.finishActiveStroke();
		this.updatePenCursorAfterPointerEnd(event);
	};

	private readonly handlePointerLeave = (event: PointerEvent): void => {
		if (!isPenPointerEvent(event)) {
			return;
		}

		if (this.activeStroke && event.pointerId === this.activeStrokePointerId) {
			return;
		}

		this.hidePenCursor();
	};

	private readonly handleCaptureWindowBlur = (): void => {
		this.hidePenCursor();
	};

	private showPenCursorFromEvent(event: PointerEvent): void {
		if (!this.settings.usePenCursorFallback || !isPenPointerEvent(event) || !this.captureEl || this.isSpaceKeyPressed) {
			this.hidePenCursor();
			return;
		}

		const cursorEl = this.ensurePenCursorEl();
		cursorEl.classList.add("is-visible");
		this.captureEl.classList.add("is-pen-cursor-active");
		this.pendingPenCursorPosition = {x: event.clientX, y: event.clientY};
		this.schedulePenCursorUpdate();
	}

	private updatePenCursorAfterPointerEnd(event: PointerEvent): void {
		if (!isPenPointerEvent(event)) {
			return;
		}

		if (event.type === "pointercancel" || !this.captureEl || !isPointerEventInsideElement(event, this.captureEl)) {
			this.hidePenCursor();
			return;
		}

		this.showPenCursorFromEvent(event);
	}

	private ensurePenCursorEl(): HTMLElement {
		if (this.penCursorEl?.isConnected) {
			return this.penCursorEl;
		}

		const cursorEl = activeDocument.createElement("div");
		cursorEl.classList.add("draw-in-canvas-pen-cursor");
		cursorEl.setAttribute("aria-hidden", "true");
		activeDocument.body.appendChild(cursorEl);
		this.penCursorEl = cursorEl;
		this.penCursorAppearanceKey = "";
		return cursorEl;
	}

	private schedulePenCursorUpdate(): void {
		if (this.penCursorFrameId !== null) {
			return;
		}

		this.penCursorFrameId = window.requestAnimationFrame(() => {
			this.penCursorFrameId = null;
			this.updatePenCursorFromPendingPosition();
		});
	}

	private updatePenCursorFromPendingPosition(): void {
		if (!this.penCursorEl || !this.pendingPenCursorPosition) {
			return;
		}

		this.syncPenCursorAppearance(this.penCursorEl);
		this.penCursorEl.setCssStyles({
			transform: `translate3d(${this.pendingPenCursorPosition.x}px, ${this.pendingPenCursorPosition.y}px, 0) translate(-50%, -50%)`,
		});
	}

	private syncPenCursorAppearance(cursorEl: HTMLElement): void {
		const color = this.settings.strokeColor;
		const size = `${this.getPenCursorDiameter()}px`;
		const appearanceKey = `${color}|${size}`;

		if (appearanceKey === this.penCursorAppearanceKey) {
			return;
		}

		cursorEl.setCssProps({
			"--draw-in-canvas-current-color": color,
			"--draw-in-canvas-pen-cursor-size": size,
		});
		this.penCursorAppearanceKey = appearanceKey;
	}

	private hidePenCursor(): void {
		this.cancelPenCursorUpdate();
		this.pendingPenCursorPosition = null;
		this.penCursorEl?.classList.remove("is-visible");
		this.captureEl?.classList.remove("is-pen-cursor-active");
	}

	private removePenCursor(): void {
		this.hidePenCursor();
		this.penCursorEl?.remove();
		this.penCursorEl = null;
		this.penCursorAppearanceKey = "";
	}

	private cancelPenCursorUpdate(): void {
		if (this.penCursorFrameId === null) {
			return;
		}

		window.cancelAnimationFrame(this.penCursorFrameId);
		this.penCursorFrameId = null;
	}

	private getPenCursorDiameter(): number {
		const diameter = normalizeStrokeWidth(this.settings.strokeWidth);
		return Math.round(Math.min(96, Math.max(8, diameter)));
	}

	private appendActiveStrokePointerPoints(event: PointerEvent): boolean {
		const activeStroke = this.activeStroke;

		if (!activeStroke) {
			return false;
		}

		if (!this.activeStrokePointMapper) {
			this.activeStrokePointMapper = this.createCanvasPointMapper();
		}

		const toCanvasPoint = this.activeStrokePointMapper;

		if (!toCanvasPoint) {
			return false;
		}

		const minimumPointDistance = getCanvasDistanceForScreenPixels(MIN_POINT_DISTANCE, this.getCanvasScreenScale());
		let didAppendPoint = false;
		const appendPointerEventPoint = (pointerEvent: PointerEvent): void => {
			const point = toCanvasPoint(pointerEvent);
			const previousPoint = activeStroke.points[activeStroke.points.length - 1];

			if (!previousPoint || distanceBetween(previousPoint, point) < minimumPointDistance) {
				return;
			}

			activeStroke.points.push(point);
			if (point.pressure !== undefined) {
				this.activeStrokeHasPressure = true;
			}
			didAppendPoint = true;
		};
		const coalescedEvents = getCoalescedPointerEvents(event);

		for (const pointerEvent of coalescedEvents) {
			appendPointerEventPoint(pointerEvent);
		}

		if (coalescedEvents.length === 0 || coalescedEvents[coalescedEvents.length - 1] !== event) {
			appendPointerEventPoint(event);
		}

		return didAppendPoint;
	}

	private scheduleActiveStrokePreviewUpdate(): void {
		if (this.activeStrokePreviewFrameId !== null) {
			return;
		}

		this.activeStrokePreviewFrameId = window.requestAnimationFrame(() => {
			this.activeStrokePreviewFrameId = null;
			this.updateActiveStrokePreview();
		});
	}

	private updateActiveStrokePreview(): void {
		if (!this.activeStroke || !this.activeStrokePathEl) {
			return;
		}

		const hasPressure = this.activeStrokeHasPressure;

		if (this.shouldUseHandwrittenStrokePath(this.activeStroke, hasPressure)) {
			this.updateHandwrittenActiveStrokePreview(this.activeStroke, hasPressure);
			return;
		}

		this.updateLinearActiveStrokePreview(this.activeStroke);
	}

	private initializeActiveStrokePreviewState(): void {
		this.resetActiveStrokePreviewState();
	}

	private resetActiveStrokePreviewState(): void {
		for (const pathEl of this.activeStrokePreviewChunkPathEls.splice(0)) {
			pathEl.remove();
		}

		this.activeStrokePreviewCommittedPointIndex = 0;
	}

	private updateLinearActiveStrokePreview(stroke: CanvasStroke): void {
		if (!this.activeStrokePathEl) {
			return;
		}

		this.flushLinearActiveStrokePreviewChunks(stroke);

		const tailStartIndex = Math.max(0, this.activeStrokePreviewCommittedPointIndex - 1);
		const tailStroke = getStrokePointSubset(stroke, tailStartIndex, stroke.points.length);
		this.updateLinearStrokePathEl(this.activeStrokePathEl, tailStroke);
		this.activeStrokePathEl.removeAttribute("opacity");
	}

	private flushLinearActiveStrokePreviewChunks(stroke: CanvasStroke): void {
		if (!this.activeStrokeGroupEl || !this.activeStrokePathEl) {
			return;
		}

		while (stroke.points.length - this.activeStrokePreviewCommittedPointIndex > ACTIVE_STROKE_PREVIEW_WINDOW_SIZE + ACTIVE_STROKE_PREVIEW_CHUNK_SIZE) {
			const chunkStartIndex = this.activeStrokePreviewCommittedPointIndex;
			const chunkEndIndex = Math.min(chunkStartIndex + ACTIVE_STROKE_PREVIEW_CHUNK_SIZE, stroke.points.length);

			if (chunkEndIndex - chunkStartIndex < 2) {
				return;
			}

			const chunkStroke = getStrokePointSubset(stroke, chunkStartIndex, chunkEndIndex);
			const chunkPathEl = activeDocument.createElementNS(SVG_NS, "path");
			chunkPathEl.classList.add("draw-in-canvas-stroke");
			this.updateLinearStrokePathEl(chunkPathEl, chunkStroke);
			chunkPathEl.removeAttribute("opacity");

			this.activeStrokeGroupEl.insertBefore(chunkPathEl, this.activeStrokePathEl);
			this.activeStrokePreviewChunkPathEls.push(chunkPathEl);
			this.activeStrokePreviewCommittedPointIndex = chunkEndIndex;
		}
	}

	private updateLinearStrokePathEl(pathEl: SVGPathElement, stroke: CanvasStroke): void {
		pathEl.classList.remove("mod-handwritten");
		pathEl.setAttribute("pointer-events", "none");
		pathEl.setAttribute("opacity", formatStrokeOpacityRatio(stroke.opacity));
		this.applyStrokeHardness(pathEl, stroke);
		pathEl.setAttribute("d", this.getStrokeCenterPath(stroke, false));
		pathEl.setAttribute("stroke", stroke.color);
		pathEl.setAttribute("stroke-width", stroke.width.toString());
		pathEl.setAttribute("fill", "none");
		pathEl.setAttribute("stroke-linecap", "round");
		pathEl.setAttribute("stroke-linejoin", "round");
	}

	private updateHandwrittenActiveStrokePreview(stroke: CanvasStroke, hasPressure: boolean): void {
		if (!this.activeStrokePathEl) {
			return;
		}

		this.flushHandwrittenActiveStrokePreviewChunks(stroke, hasPressure);

		const tailStartIndex = getHandwrittenActiveStrokePreviewTailStartIndex(this.activeStrokePreviewCommittedPointIndex);
		const tailStroke = getStrokePointSubset(stroke, tailStartIndex, stroke.points.length);
		this.updateVisibleStrokePathEl(this.activeStrokePathEl, tailStroke, false, {
			hasPressure,
			isStart: tailStartIndex === 0,
			isEnd: true,
		});
		this.activeStrokePathEl.removeAttribute("opacity");
	}

	private flushHandwrittenActiveStrokePreviewChunks(stroke: CanvasStroke, hasPressure: boolean): void {
		if (!this.activeStrokeGroupEl || !this.activeStrokePathEl) {
			return;
		}

		let chunkPlan = getNextHandwrittenActiveStrokePreviewChunk(
			stroke.points.length,
			this.activeStrokePreviewCommittedPointIndex,
		);

		while (chunkPlan) {
			const chunkStroke = getStrokePointSubset(stroke, chunkPlan.startIndex, chunkPlan.endIndex);
			const chunkPathEl = activeDocument.createElementNS(SVG_NS, "path");
			chunkPathEl.classList.add("draw-in-canvas-stroke");
			this.updateVisibleStrokePathEl(chunkPathEl, chunkStroke, false, {
				hasPressure,
				isStart: chunkPlan.startIndex === 0,
				isEnd: false,
			});
			chunkPathEl.removeAttribute("opacity");

			this.activeStrokeGroupEl.insertBefore(chunkPathEl, this.activeStrokePathEl);
			this.activeStrokePreviewChunkPathEls.push(chunkPathEl);
			this.activeStrokePreviewCommittedPointIndex = chunkPlan.nextCommittedPointIndex;

			chunkPlan = getNextHandwrittenActiveStrokePreviewChunk(
				stroke.points.length,
				this.activeStrokePreviewCommittedPointIndex,
			);
		}
	}

	private cancelActiveStrokePreviewUpdate(): void {
		if (this.activeStrokePreviewFrameId === null) {
			return;
		}

		window.cancelAnimationFrame(this.activeStrokePreviewFrameId);
		this.activeStrokePreviewFrameId = null;
	}

	private readonly handleKeyDown = (event: KeyboardEvent): void => {
		if (this.shouldUseSelectToolShortcut(event)) {
			event.preventDefault();
			event.stopPropagation();
			this.enableSelectMode();
			return;
		}

		if (event.key !== "Escape") {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.requestToggleDrawingMode();
	};

	private readonly handleSelectToolbarPointerDown = (event: PointerEvent): void => {
		if (event.button !== 0 || !this.selectButtonEl) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.selectButtonEl.focus({preventScroll: true});
		this.enableSelectMode();
	};

	private readonly handleSelectToolbarKeyDown = (event: KeyboardEvent): void => {
		if (!isActivationKey(event)) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.enableSelectMode();
	};

	private enableSelectMode(): void {
		this.closeBrushPopovers();
		this.clearToolbarPressState();

		if (this.isDrawingEnabled()) {
			this.disableDrawingMode();
			return;
		}

		this.syncToolbarButton();
	}

	private shouldUseSelectToolShortcut(event: KeyboardEvent): boolean {
		if (!this.captureEl || !isSelectToolShortcutEvent(event) || isEditableEventTarget(event.target)) {
			return false;
		}

		if (event.target instanceof Node && (this.colorPaletteEl?.contains(event.target) || this.strokeSettingsPaletteEl?.contains(event.target) || this.brushControlsEl?.contains(event.target))) {
			return false;
		}

		return this.app.workspace.getMostRecentLeaf() === this.target.leaf;
	}

	private readonly handleToolbarPointerDown = (event: PointerEvent): void => {
		if (event.button !== 0 || !this.toolbarButtonEl) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.toolbarButtonEl.focus({preventScroll: true});
		this.clearToolbarPressState();
		trySetPointerCapture(this.toolbarButtonEl, event.pointerId);

		const pressState: ToolbarPressState = {
			pointerId: event.pointerId,
			timeoutId: window.setTimeout(() => {
				if (this.toolbarPressState !== pressState) {
					return;
				}

				pressState.didOpenPalette = true;
				this.toggleColorPalette();
			}, TOOLBAR_LONG_PRESS_MS),
			didOpenPalette: false,
		};

		this.toolbarPressState = pressState;
	};

	private readonly handleToolbarPointerUp = (event: PointerEvent): void => {
		const pressState = this.toolbarPressState;

		if (!pressState || pressState.pointerId !== event.pointerId) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();

		const shouldToggleDrawingMode = !pressState.didOpenPalette;
		this.clearToolbarPressState();

		if (shouldToggleDrawingMode) {
			this.closeBrushPopovers();
			this.requestToggleDrawingMode();
		}
	};

	private readonly handleToolbarPointerCancel = (event: PointerEvent): void => {
		const pressState = this.toolbarPressState;

		if (!pressState || pressState.pointerId !== event.pointerId) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.clearToolbarPressState();
	};


	private readonly handleToolbarKeyDown = (event: KeyboardEvent): void => {
		if (event.key === "ArrowDown") {
			event.preventDefault();
			event.stopPropagation();
			this.toggleColorPalette();
			return;
		}

		if (!isActivationKey(event)) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.closeBrushPopovers();
		this.requestToggleDrawingMode();
	};

	private readonly handleColorSwatchPointerDown = (event: PointerEvent): void => {
		event.preventDefault();
		event.stopPropagation();
	};

	private readonly handleHistoryColorSwatchPointerDown = (event: PointerEvent): void => {
		const swatchEl = this.getHistoryColorSwatchEventTarget(event);

		if (!swatchEl) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
	};

	private readonly handleHistoryColorSwatchClick = (event: MouseEvent): void => {
		const swatchEl = this.getHistoryColorSwatchEventTarget(event);

		if (!swatchEl) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();

		const color = swatchEl.dataset.color;

		if (!color) {
			return;
		}

		this.setStrokeColor(color);
		this.recordColorHistory(color);
	};

	private getHistoryColorSwatchEventTarget(event: Event): HTMLElement | null {
		if (!(event.target instanceof Element) || !(event.currentTarget instanceof HTMLElement)) {
			return null;
		}

		const swatchEl = event.target.closest<HTMLElement>(".draw-in-canvas-history-color-swatch");
		return swatchEl && event.currentTarget.contains(swatchEl) ? swatchEl : null;
	}

	private readonly handlePresetColorSwatchClick = (event: MouseEvent): void => {
		event.preventDefault();
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLElement)) {
			return;
		}

		const color = event.currentTarget.dataset.color;

		if (!color) {
			return;
		}

		this.setStrokeColor(color);
		this.recordColorHistory(color);
	};

	private readonly handleColorPaletteTabClick = (event: MouseEvent): void => {
		event.preventDefault();
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLElement)) {
			return;
		}

		const tab = getColorPaletteTab(event.currentTarget.dataset.colorPaletteTab);

		if (!tab) {
			return;
		}

		this.colorPaletteTab = tab;
		this.syncColorPaletteTabControls();
		this.positionColorPalette();
	};

	private readonly handleColorPaletteTabKeyDown = (event: KeyboardEvent): void => {
		if (!(event.currentTarget instanceof HTMLElement)) {
			return;
		}

		const currentTab = getColorPaletteTab(event.currentTarget.dataset.colorPaletteTab);

		if (!currentTab) {
			return;
		}

		const nextTab = getColorPaletteTabFromKey(currentTab, event);

		if (!nextTab) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.colorPaletteTab = nextTab;
		this.syncColorPaletteTabControls();
		this.positionColorPalette();
		this.colorPaletteEl
			?.querySelector<HTMLElement>(`[data-color-palette-tab="${nextTab}"]`)
			?.focus({preventScroll: true});
	};

	private readonly handleColorValueModeClick = (event: MouseEvent): void => {
		event.preventDefault();
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLElement)) {
			return;
		}

		const mode = getColorValueMode(event.currentTarget.dataset.colorValueMode);

		if (!mode) {
			return;
		}

		this.setColorValueMode(mode);
	};

	private setColorValueMode(mode: ColorValueMode): void {
		if (mode === this.colorValueMode) {
			return;
		}

		this.colorValueMode = mode;

		if (mode === "hsl") {
			this.colorValueHsl = getColorWheelHsl(this.customColorHex, this.colorWheelHsv.h);
			this.preserveHslColorValueForHex = null;
		} else if (mode === "lab") {
			this.colorValueLab = getColorValueLab(this.customColorHex);
			this.preserveLabColorValueForHex = null;
		}

		this.syncHslSliderControls();
		this.positionColorPalette();
	}

	private readonly handleColorWheelPointerDown = (event: PointerEvent): void => {
		if (event.button !== 0 || !(event.currentTarget instanceof HTMLElement)) {
			return;
		}

		const control = getColorWheelControl(event.currentTarget.dataset.colorWheelControl);

		if (!control) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		event.currentTarget.focus({preventScroll: true});
		trySetPointerCapture(event.currentTarget, event.pointerId);
		this.updateColorWheelFromPointer(event.currentTarget, event, control);
	};

	private readonly handleColorWheelPointerMove = (event: PointerEvent): void => {
		if (!(event.currentTarget instanceof HTMLElement) || !event.currentTarget.hasPointerCapture(event.pointerId)) {
			return;
		}

		const control = getColorWheelControl(event.currentTarget.dataset.colorWheelControl);

		if (!control) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.updateColorWheelFromPointer(event.currentTarget, event, control);
	};

	private readonly handleColorWheelPointerUp = (event: PointerEvent): void => {
		if (!(event.currentTarget instanceof HTMLElement) || !event.currentTarget.hasPointerCapture(event.pointerId)) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.recordColorHistory(this.customColorHex);
	};

	private readonly handleColorWheelKeyDown = (event: KeyboardEvent): void => {
		if (!(event.currentTarget instanceof HTMLElement)) {
			return;
		}

		const control = getColorWheelControl(event.currentTarget.dataset.colorWheelControl);
		const nextColor = control === "hue"
			? getColorWheelHueKeyboardColor(this.colorWheelHsv, event)
			: control === "disc"
				? getColorWheelDiscKeyboardColor(this.colorWheelHsv, event)
				: null;

		if (!nextColor) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.setColorWheelHsv(nextColor);
		this.recordColorHistory(hsvToHex(nextColor));
	};

	private updateColorWheelFromPointer(controlEl: HTMLElement, event: PointerEvent, control: ColorWheelControl): void {
		const nextColor = control === "hue"
			? {...this.colorWheelHsv, h: getColorWheelHueFromPointer(controlEl, event.clientX, event.clientY)}
			: {...this.colorWheelHsv, ...getColorWheelDiscValuesFromPointer(controlEl, event.clientX, event.clientY)};

		this.setColorWheelHsv(nextColor);
	}

	private readonly handleHslSliderPointerDown = (event: PointerEvent): void => {
		event.stopPropagation();
	};

	private readonly handleHslSliderInput = (event: Event): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		this.updateHslSliderFromInput(event.currentTarget);
	};

	private readonly handleHslSliderChange = (event: Event): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		if (this.updateHslSliderFromInput(event.currentTarget)) {
			this.recordColorHistory(this.customColorHex);
		}
	};

	private updateHslSliderFromInput(inputEl: HTMLInputElement): boolean {
		const setting = getColorValueSliderConfig(this.colorValueMode, inputEl.dataset.colorValueSlider);

		if (!setting) {
			return false;
		}

		this.setColorValueSliderValue(setting.id, Number(inputEl.value));
		return true;
	}

	private readonly handleCurrentColorHslPointerDown = (event: PointerEvent): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement) || !event.currentTarget.readOnly) {
			return;
		}

		event.preventDefault();
		event.currentTarget.focus({preventScroll: true});
	};

	private readonly handleCurrentColorHslClick = (event: MouseEvent): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement) || !event.currentTarget.readOnly) {
			return;
		}

		event.preventDefault();

		if (event.detail >= 2) {
			this.beginCurrentColorHslEdit(event.currentTarget);
			return;
		}

		void this.copyCurrentColorHslToClipboard(event.currentTarget);
	};

	private readonly handleCurrentColorHslDoubleClick = (event: MouseEvent): void => {
		event.preventDefault();
		event.stopPropagation();

		if (event.currentTarget instanceof HTMLInputElement) {
			this.beginCurrentColorHslEdit(event.currentTarget);
		}
	};

	private readonly handleCurrentColorHslFocus = (event: FocusEvent): void => {
		if (!(event.currentTarget instanceof HTMLInputElement) || event.currentTarget.readOnly) {
			return;
		}

		const inputEl = event.currentTarget;

		window.requestAnimationFrame(() => {
			if (activeDocument.activeElement === inputEl && !inputEl.readOnly) {
				inputEl.select();
			}
		});
	};

	private readonly handleCurrentColorHslInput = (event: Event): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement) || event.currentTarget.readOnly) {
			return;
		}

		const parsedColor = parseColorValueInput(this.colorValueMode, event.currentTarget.value);
		const isEmpty = event.currentTarget.value.trim().length === 0;
		setHslInputValidity(event.currentTarget, Boolean(parsedColor) || isEmpty);

		if (!parsedColor) {
			return;
		}

		this.setColorValueHex(parsedColor.hexColor, parsedColor.fallbackHue, parsedColor.labColor, parsedColor.hslColor);
	};

	private readonly handleCurrentColorHslChange = (event: Event): void => {
		event.stopPropagation();

		if (event.currentTarget instanceof HTMLInputElement) {
			this.commitCurrentColorHslEdit(event.currentTarget);
		}
	};

	private readonly handleCurrentColorHslKeyDown = (event: KeyboardEvent): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		if (event.currentTarget.readOnly) {
			if (event.key === "Enter" || event.key === "F2") {
				event.preventDefault();
				this.beginCurrentColorHslEdit(event.currentTarget);
				return;
			}

			if (event.key === " " || isCopyShortcutEvent(event)) {
				event.preventDefault();
				void this.copyCurrentColorHslToClipboard(event.currentTarget);
			}

			return;
		}

		if (event.key === "Enter") {
			event.preventDefault();
			event.currentTarget.blur();
			return;
		}

		if (event.key === "Escape") {
			event.preventDefault();
			this.resetCurrentColorHslInput(event.currentTarget);
			event.currentTarget.blur();
		}
	};

	private beginCurrentColorHslEdit(inputEl: HTMLInputElement): void {
		inputEl.readOnly = false;
		inputEl.classList.add("is-editing");
		inputEl.value = this.getColorValueInputText();
		setHslInputValidity(inputEl, true);
		inputEl.focus({preventScroll: true});

		window.requestAnimationFrame(() => {
			if (activeDocument.activeElement === inputEl && !inputEl.readOnly) {
				inputEl.select();
			}
		});
	}

	private commitCurrentColorHslEdit(inputEl: HTMLInputElement): void {
		const wasEditing = !inputEl.readOnly;
		const parsedColor = parseColorValueInput(this.colorValueMode, inputEl.value);

		if (parsedColor && wasEditing) {
			this.setColorValueHex(parsedColor.hexColor, parsedColor.fallbackHue, parsedColor.labColor, parsedColor.hslColor);
			this.recordColorHistory(this.customColorHex);
		}

		inputEl.readOnly = true;
		inputEl.classList.remove("is-editing");
		inputEl.value = this.getColorValueInputText();
		setHslInputValidity(inputEl, true);
	}

	private resetCurrentColorHslInput(inputEl: HTMLInputElement): void {
		inputEl.readOnly = true;
		inputEl.classList.remove("is-editing");
		inputEl.value = this.getColorValueInputText();
		setHslInputValidity(inputEl, true);
	}

	private async copyCurrentColorHslToClipboard(inputEl: HTMLInputElement): Promise<void> {
		const color = this.getColorValueInputText();
		inputEl.value = color;
		setHslInputValidity(inputEl, true);

		try {
			await copyTextToClipboard(color);
			new Notice(`Copied ${color}`);
		} catch (error) {
			console.error("Draw in canvas could not copy color value", error);
			new Notice("Draw in canvas could not copy color value. See console for details.");
		}
	}

	private readonly handleCurrentColorHexPointerDown = (event: PointerEvent): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement) || !event.currentTarget.readOnly) {
			return;
		}

		event.preventDefault();
		event.currentTarget.focus({preventScroll: true});
	};

	private readonly handleCurrentColorHexClick = (event: MouseEvent): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement) || !event.currentTarget.readOnly) {
			return;
		}

		event.preventDefault();

		if (event.detail >= 2) {
			this.beginCurrentColorHexEdit(event.currentTarget);
			return;
		}

		void this.copyCurrentColorHexToClipboard(event.currentTarget);
	};

	private readonly handleCurrentColorHexDoubleClick = (event: MouseEvent): void => {
		event.preventDefault();
		event.stopPropagation();

		if (event.currentTarget instanceof HTMLInputElement) {
			this.beginCurrentColorHexEdit(event.currentTarget);
		}
	};

	private readonly handleCurrentColorHexFocus = (event: FocusEvent): void => {
		if (!(event.currentTarget instanceof HTMLInputElement) || event.currentTarget.readOnly) {
			return;
		}

		const inputEl = event.currentTarget;

		window.requestAnimationFrame(() => {
			if (activeDocument.activeElement === inputEl && !inputEl.readOnly) {
				inputEl.select();
			}
		});
	};

	private readonly handleCurrentColorHexInput = (event: Event): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement) || event.currentTarget.readOnly) {
			return;
		}

		const hexColor = normalizeHexColor(event.currentTarget.value);
		const isEmpty = event.currentTarget.value.trim().length === 0;
		setHexInputValidity(event.currentTarget, Boolean(hexColor) || isEmpty);

		if (!hexColor) {
			return;
		}

		this.customColorHex = hexColor;
		this.setStrokeColor(hexColor);
	};

	private readonly handleCurrentColorHexChange = (event: Event): void => {
		event.stopPropagation();

		if (event.currentTarget instanceof HTMLInputElement) {
			this.commitCurrentColorHexEdit(event.currentTarget);
		}
	};

	private readonly handleCurrentColorHexKeyDown = (event: KeyboardEvent): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		if (event.currentTarget.readOnly) {
			if (event.key === "Enter" || event.key === "F2") {
				event.preventDefault();
				this.beginCurrentColorHexEdit(event.currentTarget);
				return;
			}

			if (event.key === " " || isCopyShortcutEvent(event)) {
				event.preventDefault();
				void this.copyCurrentColorHexToClipboard(event.currentTarget);
			}

			return;
		}

		if (event.key === "Enter") {
			event.preventDefault();
			event.currentTarget.blur();
			return;
		}

		if (event.key === "Escape") {
			event.preventDefault();
			this.resetCurrentColorHexInput(event.currentTarget);
			event.currentTarget.blur();
		}
	};

	private beginCurrentColorHexEdit(inputEl: HTMLInputElement): void {
		inputEl.readOnly = false;
		inputEl.classList.add("is-editing");
		inputEl.value = formatHexColor(this.getColorPaletteStrokeColor());
		setHexInputValidity(inputEl, true);
		inputEl.focus({preventScroll: true});

		window.requestAnimationFrame(() => {
			if (activeDocument.activeElement === inputEl && !inputEl.readOnly) {
				inputEl.select();
			}
		});
	}

	private commitCurrentColorHexEdit(inputEl: HTMLInputElement): void {
		const wasEditing = !inputEl.readOnly;
		const hexColor = normalizeHexColor(inputEl.value);

		if (hexColor && wasEditing) {
			this.customColorHex = hexColor;
			this.setStrokeColor(hexColor);
			this.recordColorHistory(hexColor);
		}

		inputEl.readOnly = true;
		inputEl.classList.remove("is-editing");
		inputEl.value = formatHexColor(this.getColorPaletteStrokeColor());
		setHexInputValidity(inputEl, true);
	}

	private resetCurrentColorHexInput(inputEl: HTMLInputElement): void {
		inputEl.readOnly = true;
		inputEl.classList.remove("is-editing");
		inputEl.value = formatHexColor(this.getColorPaletteStrokeColor());
		setHexInputValidity(inputEl, true);
	}

	private async copyCurrentColorHexToClipboard(inputEl: HTMLInputElement): Promise<void> {
		const color = formatHexColor(this.getColorPaletteStrokeColor());
		inputEl.value = color;
		setHexInputValidity(inputEl, true);

		try {
			await copyTextToClipboard(color);
			new Notice(`Copied ${color}`);
		} catch (error) {
			console.error("Draw in canvas could not copy hex color", error);
			new Notice("Draw in canvas could not copy hex color. See console for details.");
		}
	}

	private readonly handleNativeColorPickerInput = (event: Event): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		const hexColor = normalizeHexColor(event.currentTarget.value);

		if (!hexColor) {
			return;
		}

		this.customColorHex = hexColor;
		this.setStrokeColor(hexColor);

		if (event.type === "change") {
			this.recordColorHistory(hexColor);
		}
	};

	private readonly handleCustomColorHexPointerDown = (event: PointerEvent): void => {
		event.stopPropagation();

		if (event.currentTarget instanceof HTMLInputElement) {
			this.shouldSelectCustomColorHexOnClick = activeDocument.activeElement !== event.currentTarget;
		}
	};

	private readonly handleCustomColorHexClick = (event: MouseEvent): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		if (this.shouldSelectCustomColorHexOnClick) {
			event.currentTarget.select();
			this.shouldSelectCustomColorHexOnClick = false;
		}
	};

	private readonly handleCustomColorHexFocus = (event: FocusEvent): void => {
		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		const inputEl = event.currentTarget;

		window.requestAnimationFrame(() => {
			if (activeDocument.activeElement === inputEl) {
				inputEl.select();
			}
		});
	};

	private readonly handleCustomColorHexInput = (event: Event): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		const hexColor = normalizeHexColor(event.currentTarget.value);
		const isEmpty = event.currentTarget.value.trim().length === 0;
		setHexInputValidity(event.currentTarget, Boolean(hexColor) || isEmpty);

		if (!hexColor) {
			return;
		}

		this.customColorHex = hexColor;
		this.setStrokeColor(hexColor);
	};

	private readonly handleCustomColorHexChange = (event: Event): void => {
		event.stopPropagation();
		this.shouldSelectCustomColorHexOnClick = false;

		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		const hexColor = normalizeHexColor(event.currentTarget.value);

		if (hexColor) {
			this.customColorHex = hexColor;
			this.setStrokeColor(hexColor);
			this.recordColorHistory(hexColor);
		}

		event.currentTarget.value = formatHexColor(this.customColorHex);
		setHexInputValidity(event.currentTarget, true);
	};

	private readonly handleCustomColorHexKeyDown = (event: KeyboardEvent): void => {
		event.stopPropagation();

		if (event.key !== "Enter" || !(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		event.preventDefault();
		event.currentTarget.blur();
	};

	private readonly handleCustomColorShadeClick = (event: MouseEvent): void => {
		event.preventDefault();
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLElement)) {
			return;
		}

		const color = event.currentTarget.dataset.color;

		if (!color) {
			return;
		}

		this.setStrokeColor(color);
		this.recordColorHistory(color);
	};

	private readonly handleStrokeWidthSliderPointerDown = (event: PointerEvent): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		event.currentTarget.focus({preventScroll: true});
		this.openBrushPreview(event, event.currentTarget, "size");
	};

	private readonly handleBrushSliderPointerDown = (event: PointerEvent): void => {
		if (event.button !== 0 || !(event.currentTarget instanceof HTMLElement)) {
			return;
		}

		const setting = getBrushSliderSetting(event.currentTarget.dataset.brushSlider);

		if (!setting) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		event.currentTarget.focus({preventScroll: true});
		this.openBrushPreview(event, event.currentTarget, setting);
		this.updateBrushSliderFromPointer(event.currentTarget, event);
	};

	private readonly handleBrushSliderPointerMove = (event: PointerEvent): void => {
		if (!(event.currentTarget instanceof HTMLElement) || !event.currentTarget.hasPointerCapture(event.pointerId)) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.updateBrushSliderFromPointer(event.currentTarget, event);
	};

	private readonly handleBrushSliderPointerUp = (event: PointerEvent): void => {
		if (!(event.currentTarget instanceof HTMLElement)) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.closeBrushPreview();
		if (this.getBrushControlsTarget() === "selection") {
			this.commitPendingSelectedStrokeStyleChanges();
		}
	};

	private readonly handleBrushSliderKeyDown = (event: KeyboardEvent): void => {
		if (!(event.currentTarget instanceof HTMLElement)) {
			return;
		}

		const setting = getBrushSliderSetting(event.currentTarget.dataset.brushSlider);

		if (!setting) {
			return;
		}

		const nextValue = getBrushSliderKeyboardValue(setting, event, this.getBrushSliderCurrentValue(setting));

		if (nextValue === null) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.setBrushSliderValue(setting, nextValue);
		if (this.getBrushControlsTarget() === "selection") {
			this.commitPendingSelectedStrokeStyleChanges();
		}
	};

	private readonly handleBrushButtonPointerDown = (event: PointerEvent): void => {
		event.stopPropagation();
	};

	private readonly handleBrushButtonKeyDown = (event: KeyboardEvent): void => {
		if (event.key !== "Tab") {
			event.stopPropagation();
		}
	};

	private readonly handleBrushColorButtonClick = (event: MouseEvent): void => {
		event.preventDefault();
		event.stopPropagation();
		this.toggleColorPalette(this.getBrushControlsTarget());
	};

	private readonly handleBrushSettingsButtonClick = (event: MouseEvent): void => {
		event.preventDefault();
		event.stopPropagation();
		this.toggleStrokeSettingsPalette(this.getBrushControlsTarget());
	};

	private updateBrushSliderFromPointer(sliderEl: HTMLElement, event: PointerEvent): void {
		const setting = getBrushSliderSetting(sliderEl.dataset.brushSlider);

		if (!setting) {
			return;
		}

		this.setBrushSliderValue(setting, getBrushSliderValueFromPointer(setting, sliderEl, event.clientY));
	}

	private getBrushSliderCurrentValue(setting: BrushSliderSetting): number {
		const style = this.getBrushControlsStyle();
		return setting === "size"
			? normalizeStrokeWidth(style.width)
			: normalizeStrokeOpacity(style.opacity);
	}

	private setBrushSliderValue(setting: BrushSliderSetting, value: number): void {
		const target = this.getBrushControlsTarget();

		if (setting === "size") {
			const strokeWidth = normalizeStrokeWidth(value);

			if (target === "selection") {
				this.setSelectedStrokeWidth(strokeWidth);
			} else {
				this.setStrokeWidth(strokeWidth);
			}

			this.updateBrushPreview("size");
			return;
		}

		const strokeOpacity = normalizeStrokeOpacity(value);

		if (target === "selection") {
			this.setSelectedStrokeOpacity(strokeOpacity);
		} else {
			this.setStrokeOpacity(strokeOpacity);
		}

		this.updateBrushPreview("opacity");
	}

	private readonly handleStrokeWidthSliderKeyDown = (event: KeyboardEvent): void => {
		event.stopPropagation();
	};

	private readonly handleStrokeWidthSliderInput = (event: Event): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		const strokeWidth = Number(event.currentTarget.value);

		if (this.strokeSettingsPaletteTarget === "selection") {
			this.setSelectedStrokeWidth(strokeWidth);
			return;
		}

		this.setStrokeWidth(strokeWidth);
		this.updateBrushPreview("size");
	};

	private readonly handleStrokeHardnessSliderInput = (event: Event): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		if (this.strokeSettingsPaletteTarget === "selection") {
			this.setSelectedStrokeHardness(Number(event.currentTarget.value));
			return;
		}

		this.setStrokeHardness(Number(event.currentTarget.value));
	};

	private readonly handleStrokeOpacitySliderInput = (event: Event): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		if (this.strokeSettingsPaletteTarget === "selection") {
			this.setSelectedStrokeOpacity(Number(event.currentTarget.value));
			return;
		}

		this.setStrokeOpacity(Number(event.currentTarget.value));
		this.updateBrushPreview("opacity");
	};

	private readonly handleFreehandSliderInput = (event: Event): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		const setting = getFreehandSliderSetting(event.currentTarget.dataset.freehandSetting);

		if (!setting) {
			return;
		}

		if (this.strokeSettingsPaletteTarget === "selection") {
			this.setSelectedStrokeFreehandSliderValue(setting, Number(event.currentTarget.value));
			return;
		}

		this.setFreehandSliderValue(setting, Number(event.currentTarget.value));
	};

	private readonly handleHandwritingToggleChange = (event: Event): void => {
		event.stopPropagation();

		if (!(event.currentTarget instanceof HTMLInputElement)) {
			return;
		}

		if (this.strokeSettingsPaletteTarget === "selection") {
			this.setSelectedStrokeBeautifulStrokes(event.currentTarget.checked);
			return;
		}

		this.setBeautifulStrokes(event.currentTarget.checked);
	};

	private readonly handleFreehandResetClick = (event: MouseEvent): void => {
		event.preventDefault();
		event.stopPropagation();
		if (this.strokeSettingsPaletteTarget === "selection") {
			this.resetSelectedStrokeFreehandSliderValues();
			return;
		}

		this.resetFreehandSliderValues();
	};

	private readonly handleBrushPreviewPointerMove = (event: PointerEvent): void => {
		const state = this.brushPreviewState;

		if (!state || state.pointerId !== event.pointerId) {
			return;
		}

		this.positionBrushPreview(event.clientX, event.clientY);
		this.updateBrushPreview(state.setting);
	};

	private readonly handleBrushPreviewPointerUp = (event: PointerEvent): void => {
		const state = this.brushPreviewState;

		if (!state || state.pointerId !== event.pointerId) {
			return;
		}

		this.closeBrushPreview();
	};

	private readonly handleBrushPreviewWindowBlur = (): void => {
		this.closeBrushPreview();
	};

	private readonly handleBrushPopoverDocumentPointerDown = (event: PointerEvent): void => {
		const target = event.target;

		if (target instanceof Node && (this.toolbarGroupEl?.contains(target) || this.colorPaletteEl?.contains(target) || this.strokeSettingsPaletteEl?.contains(target) || this.brushControlsEl?.contains(target) || this.strokeScaleMenuContainerEl?.contains(target))) {
			return;
		}

		this.closeBrushPopovers();
	};

	private readonly handleColorPaletteDocumentKeyDown = (event: KeyboardEvent): void => {
		if (event.key !== "Escape") {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		const focusTargetEl = this.colorPaletteTriggerEl ?? this.brushColorButtonEl ?? this.toolbarButtonEl;
		this.closeColorPalette();
		focusTargetEl?.focus({preventScroll: true});
	};

	private readonly handleStrokeSettingsPaletteDocumentKeyDown = (event: KeyboardEvent): void => {
		if (event.key !== "Escape") {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		const focusTargetEl = this.strokeSettingsPaletteTriggerEl ?? this.brushSettingsButtonEl;
		this.closeStrokeSettingsPalette();
		focusTargetEl?.focus({preventScroll: true});
	};

	private readonly handleStrokePointerDown = (event: PointerEvent): void => {
		if (isPenEraserPointerEvent(event)) {
			this.handleEraserPointerDown(event);
			return;
		}

		if (this.eraserDragState) {
			event.preventDefault();
			event.stopPropagation();
			return;
		}

		if (this.captureEl || event.button !== 0) {
			return;
		}

		if (this.isSpaceKeyPressed) {
			return;
		}

		if (isCanvasControlTarget(event.target)) {
			return;
		}

		const point = this.clientPointToCanvasPoint(event);

		if (!point) {
			return;
		}

		const resizeHandle = this.findResizeHandleAtPoint(point);

		if (resizeHandle && this.startStrokeResize(event.pointerId, resizeHandle)) {
			event.preventDefault();
			event.stopPropagation();
			return;
		}

		const stroke = this.findStrokeAtPoint(point);

		if (stroke) {
			this.handleStrokeHitPointerDown(event, point, stroke);
			return;
		}

		if (this.isPointInSelectionBox(point)) {
			const strokeIds = this.getSelectedStrokeIds();

			if (strokeIds.length > 0 && this.startStrokeDrag(event.pointerId, point, strokeIds)) {
				event.preventDefault();
				event.stopPropagation();
			}

			return;
		}

		if (isNativeCanvasContentTarget(event.target)) {
			if (!hasSelectionModifier(event)) {
				this.selectStrokes([]);
			}

			return;
		}

		this.startNativeSelectionDrag(event, point);
	};

	private readonly handleStrokePointerMove = (event: PointerEvent): void => {
		if (this.eraserDragState && event.pointerId === this.eraserDragState.pointerId) {
			this.handleEraserPointerMove(event);
			return;
		}

		if (this.resizeState && event.pointerId === this.resizeState.pointerId) {
			this.handleStrokeResizePointerMove(event, this.resizeState);
			return;
		}

		if (this.dragState && event.pointerId === this.dragState.pointerId) {
			this.handleStrokeDragPointerMove(event, this.dragState);
			return;
		}

		if (this.nativeSelectionDragState && event.pointerId === this.nativeSelectionDragState.pointerId) {
			this.handleNativeSelectionDragPointerMove(event, this.nativeSelectionDragState);
			return;
		}

		this.updateInteractionCursorFromEvent(event);
	};

	private readonly handleStrokePointerUp = (event: PointerEvent): void => {
		if (this.eraserDragState && event.pointerId === this.eraserDragState.pointerId) {
			this.handleEraserPointerUp(event);
			return;
		}

		if (this.resizeState && event.pointerId === this.resizeState.pointerId) {
			this.handleStrokeResizePointerUp(event, this.resizeState);
			return;
		}

		if (this.dragState && event.pointerId === this.dragState.pointerId) {
			this.handleStrokeDragPointerUp(event, this.dragState);
			return;
		}

		if (this.nativeSelectionDragState && event.pointerId === this.nativeSelectionDragState.pointerId) {
			this.handleNativeSelectionDragPointerUp(event, this.nativeSelectionDragState);
		}
	};

	private updateInteractionCursorFromEvent(event: PointerEvent): void {
		// Cursor feedback only needs frame granularity, but pointermove (including
		// pen hover) can fire several times per frame. Retain the latest event and
		// hit-test once per animation frame instead.
		this.pendingInteractionCursorEvent = event;

		if (this.interactionCursorFrameId !== null) {
			return;
		}

		this.interactionCursorFrameId = window.requestAnimationFrame(() => {
			this.interactionCursorFrameId = null;
			const pendingEvent = this.pendingInteractionCursorEvent;
			this.pendingInteractionCursorEvent = null;

			if (pendingEvent) {
				this.applyInteractionCursorFromEvent(pendingEvent);
			}
		});
	}

	private applyInteractionCursorFromEvent(event: PointerEvent): void {
		if (this.captureEl || this.isSpaceKeyPressed || isNativeCanvasContentTarget(event.target) || isCanvasControlTarget(event.target)) {
			this.setInteractionCursor(null);
			return;
		}

		const point = this.clientPointToCanvasPoint(event);

		if (!point) {
			this.setInteractionCursor(null);
			return;
		}

		const resizeHandle = this.findResizeHandleAtPoint(point);

		if (resizeHandle) {
			this.setInteractionCursor(getResizeHandleCursor(resizeHandle));
			return;
		}

		this.setInteractionCursor(this.findStrokeAtPoint(point) ? "move" : null);
	}

	private setInteractionCursor(cursor: string | null): void {
		if (this.interactionCursor === cursor) {
			return;
		}

		this.interactionCursor = cursor;
		this.strokeInteractionEl?.setCssStyles({cursor: cursor ?? ""});
	}

	private readonly handleStrokePointerLeave = (): void => {
		if (this.resizeState || this.dragState || this.nativeSelectionDragState) {
			return;
		}

		this.setInteractionCursor(null);
	};

	private handleStrokeHitPointerDown(event: PointerEvent, point: StrokePoint, stroke: CanvasStroke): void {
		event.preventDefault();
		event.stopPropagation();

		const isSelected = this.selectedStrokeIds.has(stroke.id);

		if (hasSelectionModifier(event)) {
			if (isSelected) {
				this.selectedStrokeIds.delete(stroke.id);
				this.syncVisibleStrokeElements();
				this.renderSelectionBox();
				return;
			}

			this.selectStrokes([...this.selectedStrokeIds, stroke.id]);
		} else if (!isSelected) {
			this.selectStrokes([stroke.id]);
		}

		this.startStrokeDrag(event.pointerId, point, this.getSelectedStrokeIds());
	}

	private startStrokeDrag(pointerId: number, startPoint: StrokePoint, strokeIds: readonly string[]): boolean {
		const strokeGroupEls = strokeIds.map((strokeId) => this.findStrokeGroupEl(strokeId)).filter(isPresent);

		if (strokeGroupEls.length === 0) {
			return false;
		}

		this.clearNativeSelectionDrag();
		this.dragState = {
			pointerId,
			strokeIds: [...strokeIds],
			startPoint,
			currentDelta: {x: 0, y: 0},
			strokeGroupEls,
			hasMoved: false,
		};

		if (this.strokeInteractionEl) {
			trySetPointerCapture(this.strokeInteractionEl, pointerId);
		}

		return true;
	}

	private handleStrokeDragPointerMove(event: PointerEvent, dragState: StrokeDragState): void {
		const point = this.clientPointToCanvasPoint(event);

		if (!point) {
			return;
		}

		const delta = {
			x: roundCoordinate(point.x - dragState.startPoint.x),
			y: roundCoordinate(point.y - dragState.startPoint.y),
		};

		if (!dragState.hasMoved && Math.hypot(delta.x, delta.y) < DRAG_MOVE_THRESHOLD) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		dragState.hasMoved = true;
		dragState.currentDelta = delta;
		this.applyStrokeDragTransform(dragState, delta);
	}

	private handleStrokeDragPointerUp(event: PointerEvent, dragState: StrokeDragState): void {
		event.preventDefault();
		event.stopPropagation();

		if (this.strokeInteractionEl?.hasPointerCapture(event.pointerId)) {
			this.strokeInteractionEl.releasePointerCapture(event.pointerId);
		}

		this.dragState = null;
		this.clearStrokeDragTransform(dragState);

		if (!dragState.hasMoved) {
			return;
		}

		const delta = dragState.currentDelta;
		const movedStrokeIds: string[] = [];

		for (const strokeId of dragState.strokeIds) {
			const stroke = this.findStroke(strokeId);

			if (!stroke) {
				continue;
			}

			this.translateStroke(stroke, delta);
			this.updateStrokeElement(stroke);
			movedStrokeIds.push(strokeId);
		}

		if (movedStrokeIds.length === 0) {
			this.renderSelectionBox();
			return;
		}

		this.selectStrokes(movedStrokeIds);
		this.pushHistory({
			type: "move-strokes",
			strokeIds: movedStrokeIds,
			delta,
		});
		this.hasPendingSave = true;
		this.scheduleSave();
	}

	private startStrokeResize(pointerId: number, handle: ResizeHandle): boolean {
		const selection = this.getSelectedStrokeBounds();
		const strokeIds = this.getSelectedStrokeIds();
		const strokeGroupEls = strokeIds.map((strokeId) => this.findStrokeGroupEl(strokeId)).filter(isPresent);

		if (!selection || strokeGroupEls.length === 0) {
			return false;
		}

		const outerBounds = expandBounds(selection.bounds, selection.padding);
		const origin = getResizeHandlePoint(outerBounds, getOppositeResizeHandle(handle));
		const referencePoint = getResizeHandlePoint(outerBounds, handle);
		const referenceDistance = Math.max(distanceBetween(origin, referencePoint), 1);

		this.clearNativeSelectionDrag();
		this.dragState = null;
		this.resizeState = {
			pointerId,
			strokeIds,
			handle,
			origin,
			referencePoint,
			referenceDistance,
			currentScale: 1,
			strokeGroupEls,
			hasMoved: false,
		};

		this.setInteractionCursor(getResizeHandleCursor(handle));
		if (this.strokeInteractionEl) {
			trySetPointerCapture(this.strokeInteractionEl, pointerId);
		}

		return true;
	}

	private handleStrokeResizePointerMove(event: PointerEvent, resizeState: StrokeResizeState): void {
		const point = this.clientPointToCanvasPoint(event);

		if (!point) {
			return;
		}

		const minimumScale = this.settings.allowTinyCanvasElements ? TINY_ELEMENT_MIN_RESIZE_SCALE : MIN_RESIZE_SCALE;
		const scale = Math.max(minimumScale, distanceBetween(resizeState.origin, point) / resizeState.referenceDistance);

		if (!resizeState.hasMoved && Math.abs(scale - 1) < RESIZE_SCALE_EPSILON) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.setInteractionCursor(getResizeHandleCursor(resizeState.handle));
		resizeState.hasMoved = true;
		resizeState.currentScale = scale;
		this.applyStrokeResizeTransform(resizeState, scale);
	}

	private handleStrokeResizePointerUp(event: PointerEvent, resizeState: StrokeResizeState): void {
		event.preventDefault();
		event.stopPropagation();

		if (this.strokeInteractionEl?.hasPointerCapture(event.pointerId)) {
			this.strokeInteractionEl.releasePointerCapture(event.pointerId);
		}

		this.resizeState = null;
		this.clearStrokeResizeTransform(resizeState);
		this.updateInteractionCursorFromEvent(event);

		if (!resizeState.hasMoved || Math.abs(resizeState.currentScale - 1) < RESIZE_SCALE_EPSILON) {
			this.renderSelectionBox();
			return;
		}

		const resizedStrokeIds: string[] = [];

		for (const strokeId of resizeState.strokeIds) {
			const stroke = this.findStroke(strokeId);

			if (!stroke) {
				continue;
			}

			this.scaleStroke(stroke, resizeState.origin, resizeState.currentScale);
			this.updateStrokeElement(stroke);
			resizedStrokeIds.push(strokeId);
		}

		if (resizedStrokeIds.length === 0) {
			this.renderSelectionBox();
			return;
		}

		this.selectStrokes(resizedStrokeIds);
		this.pushHistory({
			type: "resize-strokes",
			strokeIds: resizedStrokeIds,
			origin: resizeState.origin,
			scale: resizeState.currentScale,
		});
		this.hasPendingSave = true;
		this.scheduleSave();
		this.updateInteractionCursorFromEvent(event);
	}

	private handleEraserPointerDown(event: PointerEvent): void {
		if (this.eraserDragState || this.isSpaceKeyPressed || isCanvasControlTarget(event.target)) {
			return;
		}

		const point = this.clientPointToCanvasPoint(event);

		if (!point) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();

		if (this.strokeInteractionEl) {
			trySetPointerCapture(this.strokeInteractionEl, event.pointerId);
		}

		const originalIndexByStrokeId = new Map<string, number>();
		this.drawingData.strokes.forEach((stroke, index) => originalIndexByStrokeId.set(stroke.id, index));
		this.eraserDragState = {
			pointerId: event.pointerId,
			erasedStrokes: [],
			erasedIndices: [],
			erasedStrokeIds: new Set<string>(),
			originalIndexByStrokeId,
			pendingPoints: [],
			lastProcessedPoint: point,
		};

		this.eraseStrokesAtPoint(point, this.eraserDragState);
	}

	private handleEraserPointerMove(event: PointerEvent): void {
		const state = this.eraserDragState;

		if (!state) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		const coalescedEvents = getCoalescedPointerEvents(event);
		const events = coalescedEvents.length > 0 ? coalescedEvents : [event];

		for (const coalescedEvent of events) {
			const point = this.clientPointToCanvasPoint(coalescedEvent);

			if (point) {
				state.pendingPoints.push(point);
			}
		}

		this.scheduleEraserHitTests();
	}

	private scheduleEraserHitTests(): void {
		if (this.eraserHitTestFrameId !== null) {
			return;
		}

		this.eraserHitTestFrameId = window.requestAnimationFrame(() => {
			this.eraserHitTestFrameId = null;

			if (this.eraserDragState) {
				this.processEraserPendingPoints(this.eraserDragState);
			}
		});
	}

	private processEraserPendingPoints(state: EraserDragState): void {
		// Hit tests within a fraction of the hit radius are redundant: coverage
		// overlaps completely, so decimate them. Fast drags still hit everything
		// along the path because consecutive processed points stay within the radius.
		const epsilon = this.getCanvasUnitsForScreenPixels(MIN_HIT_TARGET_SIZE) / 2;

		for (const point of state.pendingPoints) {
			const last = state.lastProcessedPoint;

			if (last && Math.hypot(point.x - last.x, point.y - last.y) < epsilon) {
				continue;
			}

			state.lastProcessedPoint = point;
			this.eraseStrokesAtPoint(point, state);
		}

		state.pendingPoints.length = 0;
	}

	private handleEraserPointerUp(event: PointerEvent): void {
		const state = this.eraserDragState;

		if (!state) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();

		if (this.eraserHitTestFrameId !== null) {
			window.cancelAnimationFrame(this.eraserHitTestFrameId);
			this.eraserHitTestFrameId = null;
		}
		this.processEraserPendingPoints(state);

		if (this.strokeInteractionEl?.hasPointerCapture(event.pointerId)) {
			this.strokeInteractionEl.releasePointerCapture(event.pointerId);
		}

		this.eraserDragState = null;

		if (state.erasedStrokes.length === 0) {
			return;
		}

		const entries = state.erasedStrokes
			.map((stroke, index) => ({stroke, originalIndex: state.erasedIndices[index] ?? 0}))
			.sort((a, b) => a.originalIndex - b.originalIndex);

		this.pushHistory({
			type: "delete-strokes",
			strokes: entries.map((entry) => entry.stroke),
			indices: entries.map((entry) => entry.originalIndex),
		});
		this.syncVisibleStrokeElements();
		this.hasPendingSave = true;
		this.scheduleSave();
	}

	private eraseStrokesAtPoint(point: StrokePoint, state: EraserDragState): void {
		const hitStrokes = this.findStrokesAtPoint(point).filter((stroke) => !state.erasedStrokeIds.has(stroke.id));

		if (hitStrokes.length === 0) {
			return;
		}

		for (const stroke of hitStrokes) {
			state.erasedStrokeIds.add(stroke.id);
			state.erasedStrokes.push(cloneStroke(stroke));
			state.erasedIndices.push(state.originalIndexByStrokeId.get(stroke.id) ?? 0);
		}

		this.removeStrokes(hitStrokes.map((stroke) => stroke.id));
	}

	private startNativeSelectionDrag(event: PointerEvent, point: StrokePoint): void {
		const state: NativeSelectionDragState = {
			pointerId: event.pointerId,
			startPoint: point,
			currentPoint: point,
			initialSelectedStrokeIds: new Set(this.selectedStrokeIds),
			isAdditive: hasSelectionModifier(event),
			hasMoved: false,
		};

		this.nativeSelectionDragState = state;

		if (!state.isAdditive) {
			this.selectStrokes([]);
		}
	}

	private handleNativeSelectionDragPointerMove(event: PointerEvent, state: NativeSelectionDragState): void {
		const point = this.clientPointToCanvasPoint(event);

		if (!point) {
			return;
		}

		const delta = {
			x: point.x - state.startPoint.x,
			y: point.y - state.startPoint.y,
		};

		if (!state.hasMoved && Math.hypot(delta.x, delta.y) < DRAG_MOVE_THRESHOLD) {
			return;
		}

		state.hasMoved = true;
		state.currentPoint = point;
		this.selectStrokes(this.getNativeSelectionDragStrokeIds(state));
	}

	private handleNativeSelectionDragPointerUp(_event: PointerEvent, state: NativeSelectionDragState): void {
		this.nativeSelectionDragState = null;

		if (!state.hasMoved) {
			if (!state.isAdditive) {
				this.selectStrokes([]);
			}

			return;
		}

		this.selectStrokes(this.getNativeSelectionDragStrokeIds(state));
	}

	private getNativeSelectionDragStrokeIds(state: NativeSelectionDragState): string[] {
		const selectionBounds = getBoundsFromPoints(state.startPoint, state.currentPoint);
		const selectedStrokeIds = state.isAdditive ? new Set(state.initialSelectedStrokeIds) : new Set<string>();
		const screenSelectionPadding = this.getCanvasUnitsForScreenPixels(SELECTION_PADDING);
		const candidateStrokeIds = this.strokeSpatialIndex.queryBounds(expandSpatialBounds(selectionBounds, screenSelectionPadding));

		for (const strokeId of candidateStrokeIds) {
			const stroke = this.findStroke(strokeId);

			if (!stroke) {
				continue;
			}

			const bounds = this.getStrokeBounds(stroke);
			const selectionPadding = Math.max(stroke.width / 2, screenSelectionPadding);

			if (!bounds || !doBoundsIntersect(selectionBounds, bounds, selectionPadding)) {
				continue;
			}

			selectedStrokeIds.add(stroke.id);
		}

		return this.strokeSpatialIndex.sortIdsByOrder(Array.from(selectedStrokeIds));
	}

	private clearNativeSelectionDrag(): void {
		this.nativeSelectionDragState = null;
	}

	private readonly handleWindowKeyDown = (event: KeyboardEvent): void => {
		this.handleDrawingHistoryShortcut(event);
	};

	private handleDrawingHistoryShortcut(event: KeyboardEvent): boolean {
		const action = getDrawingHistoryShortcutAction(event);

		if (!action || !this.shouldUseDrawingHistoryShortcut(event, action)) {
			return false;
		}

		event.preventDefault();
		event.stopPropagation();
		event.stopImmediatePropagation();

		if (action === "undo") {
			void this.undoLastStroke();
		} else {
			void this.redoLastStroke();
		}

		return true;
	}

	private shouldUseDrawingHistoryShortcut(event: KeyboardEvent, action: DrawingHistoryShortcutAction): boolean {
		if (isEditableEventTarget(event.target) || this.app.workspace.getMostRecentLeaf() !== this.target.leaf) {
			return false;
		}

		return action === "undo" ? this.undoStack.length > 0 : this.redoStack.length > 0;
	}

	private readonly handleDocumentKeyDown = (event: KeyboardEvent): void => {
		if (this.handleDrawingHistoryShortcut(event)) {
			return;
		}

		if (this.shouldUseSelectToolShortcut(event)) {
			event.preventDefault();
			event.stopPropagation();
			this.enableSelectMode();
			return;
		}

		if (event.target instanceof Node && this.brushControlsEl?.contains(event.target)) {
			return;
		}

		if (isSpaceKeyEvent(event) && !isEditableEventTarget(event.target)) {
			this.isSpaceKeyPressed = true;
			return;
		}

		if (this.captureEl || this.selectedStrokeIds.size === 0) {
			return;
		}

		if (event.key !== "Delete" && event.key !== "Backspace") {
			return;
		}

		if (isEditableEventTarget(event.target)) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.deleteSelectedStrokes();
	};

	private readonly handleDocumentKeyUp = (event: KeyboardEvent): void => {
		if (isSpaceKeyEvent(event)) {
			this.isSpaceKeyPressed = false;
		}
	};

	private readonly handleWindowBlur = (): void => {
		this.isSpaceKeyPressed = false;
	};

	private readonly handleWindowResize = (): void => {
		this.scheduleCanvasDomSync();
		this.scheduleRenderViewportSync();
	};

	private readonly handleCanvasUndoPointerDown = (event: PointerEvent): void => {
		if (this.undoStack.length === 0) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.suppressNextNativeUndoClick = true;
		void this.undoLastStroke();
	};

	private readonly handleCanvasRedoPointerDown = (event: PointerEvent): void => {
		if (this.redoStack.length === 0) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		void this.redoLastStroke();
		this.suppressNextNativeRedoClick = true;
	};

	private readonly handleCanvasUndoClick = (event: MouseEvent): void => {
		if (!this.suppressNextNativeUndoClick) {
			return;
		}

		this.suppressNextNativeUndoClick = false;
		event.preventDefault();
		event.stopPropagation();
	};

	private readonly handleCanvasRedoClick = (event: MouseEvent): void => {
		if (!this.suppressNextNativeRedoClick) {
			return;
		}

		this.suppressNextNativeRedoClick = false;
		event.preventDefault();
		event.stopPropagation();
	};

	private readonly handleCanvasUndoKeyDown = (event: KeyboardEvent): void => {
		if (!isActivationKey(event) || this.undoStack.length === 0) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.suppressNextNativeUndoClick = true;
		void this.undoLastStroke();
	};

	private readonly handleCanvasRedoKeyDown = (event: KeyboardEvent): void => {
		if (!isActivationKey(event) || this.redoStack.length === 0) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();
		this.suppressNextNativeRedoClick = true;
		void this.redoLastStroke();
	};

	private finishActiveStroke(): void {
		if (!this.activeStroke) {
			return;
		}

		const completedStroke = this.activeStroke;
		this.cancelActiveStrokePreviewUpdate();
		const firstPoint = completedStroke.points[0];

		if (firstPoint && completedStroke.points.length === 1) {
			const dotEndPoint: StrokePoint = {
				x: roundCoordinate(firstPoint.x + 0.01),
				y: roundCoordinate(firstPoint.y + 0.01),
			};

			if (firstPoint.pressure !== undefined) {
				dotEndPoint.pressure = firstPoint.pressure;
			}

			completedStroke.points.push(dotEndPoint);
		}

		this.strokePathCache.invalidateStroke(completedStroke.id);
		const completedBounds = this.setStrokeBounds(completedStroke);

		if (completedBounds) {
			this.strokeSpatialIndex.updateBounds(
				completedStroke.id,
				getStrokeSpatialIndexBounds(completedBounds, completedStroke.width),
			);
		}
		this.invalidateRasterTilesForStrokeGeometries([{
			bounds: completedBounds,
			strokeWidth: completedStroke.width,
		}]);
		const activeStrokeGroupEl = this.activeStrokeGroupEl;
		this.activeStroke = null;
		this.activeStrokeGroupEl = null;
		this.activeStrokePathEl = null;
		this.activeStrokePointerId = null;
		this.activeStrokePointerType = null;
		this.activeStrokeHasPressure = false;
		this.activeStrokePointMapper = null;
		this.resetActiveStrokePreviewState();
		this.scheduleCommittedStrokeRender(activeStrokeGroupEl);
		this.pushHistory({type: "add-stroke", stroke: cloneStroke(completedStroke)});
		this.scheduleSave();
	}

	private selectStrokes(strokeIds: readonly string[]): void {
		const nextSelectedStrokeIds = new Set<string>();

		for (const strokeId of strokeIds) {
			if (this.findStroke(strokeId)) {
				nextSelectedStrokeIds.add(strokeId);
			}
		}

		const didSelectionChange = nextSelectedStrokeIds.size !== this.selectedStrokeIds.size
			|| Array.from(nextSelectedStrokeIds).some((strokeId) => !this.selectedStrokeIds.has(strokeId));

		if (didSelectionChange) {
			this.commitPendingSelectedStrokeRecolor();
		}

		this.selectedStrokeIds.clear();

		for (const strokeId of nextSelectedStrokeIds) {
			this.selectedStrokeIds.add(strokeId);
		}

		this.syncVisibleStrokeElements();
		this.renderSelectionBox();
		this.syncBrushControlsMountState();

		if (this.colorPaletteTarget === "selection") {
			if (this.selectedStrokeIds.size === 0) {
				this.closeColorPalette();
			} else {
				this.syncColorPaletteSelection();
				this.positionColorPalette();
			}
		}

		if (this.strokeSettingsPaletteTarget === "selection") {
			if (this.selectedStrokeIds.size === 0) {
				this.closeStrokeSettingsPalette();
			} else {
				this.syncStrokeSettingsPaletteControls();
				this.positionStrokeSettingsPalette();
			}
		}
	}

	private getSelectedStrokeIds(): string[] {
		const selectedStrokeIds: string[] = [];

		for (const stroke of this.drawingData.strokes) {
			if (this.selectedStrokeIds.has(stroke.id)) {
				selectedStrokeIds.push(stroke.id);
			}
		}

		return selectedStrokeIds;
	}

	private syncChangedSelectedStrokeElements(previousSelectedStrokeIds: ReadonlySet<string>): void {
		for (const strokeId of previousSelectedStrokeIds) {
			this.syncSelectedStrokeElement(strokeId);
		}

		for (const strokeId of this.selectedStrokeIds) {
			if (!previousSelectedStrokeIds.has(strokeId)) {
				this.syncSelectedStrokeElement(strokeId);
			}
		}
	}

	private syncSelectedStrokeElement(strokeId: string): void {
		const groupEl = this.findStrokeGroupEl(strokeId);
		groupEl?.classList.toggle("is-selected", this.selectedStrokeIds.has(strokeId));
	}

	private syncSelectedStrokeElements(): void {
		for (const [strokeId, groupEl] of this.strokeGroupById) {
			if (!groupEl.isConnected) {
				this.strokeGroupById.delete(strokeId);
				continue;
			}

			groupEl.classList.toggle("is-selected", this.selectedStrokeIds.has(strokeId));
		}
	}

	private renderSelectionBox(): void {
		this.removeSelectionOverlay();

		const selection = this.getSelectedStrokeBounds();

		if (!this.svgEl || !selection) {
			return;
		}

		this.syncTinyControlScale();

		const outerBounds = expandBounds(selection.bounds, selection.padding);
		const canvasUnitsPerPixel = this.getCanvasUnitsForScreenPixels(1);

		const rectEl = activeDocument.createElementNS(SVG_NS, "rect");
		rectEl.classList.add("draw-in-canvas-selection-box");
		rectEl.setAttribute("x", roundCoordinate(outerBounds.minX).toString());
		rectEl.setAttribute("y", roundCoordinate(outerBounds.minY).toString());
		rectEl.setAttribute("width", roundCoordinate(outerBounds.maxX - outerBounds.minX).toString());
		rectEl.setAttribute("height", roundCoordinate(outerBounds.maxY - outerBounds.minY).toString());
		rectEl.setAttribute("rx", formatSvgLength(SELECTION_CORNER_RADIUS * canvasUnitsPerPixel));
		rectEl.style.setProperty("stroke-width", formatSvgLength(SELECTION_STROKE_WIDTH * canvasUnitsPerPixel));
		rectEl.style.setProperty(
			"stroke-dasharray",
			`${formatSvgLength(SELECTION_DASH_LENGTH * canvasUnitsPerPixel)} ${formatSvgLength(SELECTION_DASH_GAP * canvasUnitsPerPixel)}`,
		);
		rectEl.setAttribute("pointer-events", "none");
		this.svgEl.appendChild(rectEl);
		this.selectionBoxEl = rectEl;

		for (const handle of ["nw", "ne", "se", "sw"] as const) {
			const handleEl = this.createSelectionHandleEl(handle, outerBounds);
			this.svgEl.appendChild(handleEl);
			this.selectionHandleEls.push(handleEl);
		}

		this.renderStrokeScaleMenu(outerBounds);
	}

	private removeSelectionOverlay(): void {
		this.removeStrokeScaleMenu();
		this.selectionBoxEl?.remove();
		this.selectionBoxEl = null;

		for (const handleEl of this.selectionHandleEls.splice(0)) {
			handleEl.remove();
		}
	}

	private createSelectionHandleEl(handle: ResizeHandle, bounds: StrokeBounds): SVGRectElement {
		const point = getResizeHandlePoint(bounds, handle);
		const handleEl = activeDocument.createElementNS(SVG_NS, "rect");
		handleEl.classList.add("draw-in-canvas-selection-handle", `mod-${handle}`);
		handleEl.dataset.resizeHandle = handle;
		const handleSize = this.getCanvasUnitsForScreenPixels(RESIZE_HANDLE_SIZE);
		const halfHandleSize = handleSize / 2;
		handleEl.setAttribute("x", roundCoordinate(point.x - halfHandleSize).toString());
		handleEl.setAttribute("y", roundCoordinate(point.y - halfHandleSize).toString());
		handleEl.setAttribute("width", formatSvgLength(handleSize));
		handleEl.setAttribute("height", formatSvgLength(handleSize));
		handleEl.setAttribute("rx", formatSvgLength(this.getCanvasUnitsForScreenPixels(SELECTION_HANDLE_CORNER_RADIUS)));
		handleEl.style.setProperty("stroke-width", formatSvgLength(this.getCanvasUnitsForScreenPixels(SELECTION_STROKE_WIDTH)));
		handleEl.setAttribute("pointer-events", "none");
		return handleEl;
	}

	private syncSelectedStrokeScaleMenuPosition(): void {
		const selection = this.getSelectedStrokeBounds();

		if (!selection) {
			this.removeStrokeScaleMenu();
			return;
		}

		this.renderStrokeScaleMenu(expandBounds(selection.bounds, selection.padding));
	}

	private renderStrokeScaleMenu(bounds: StrokeBounds): void {
		if (!this.settings.allowTinyCanvasElements || !this.svgEl) {
			this.removeStrokeScaleMenu();
			return;
		}

		const wrapperEl = this.findCanvasWrapperEl();

		if (!this.strokeScaleMenuContainerEl?.isConnected || this.strokeScaleMenuContainerEl.parentElement !== wrapperEl) {
			this.removeStrokeScaleMenu();
			this.strokeScaleMenuContainerEl = this.createStrokeScaleMenuContainerEl();
			wrapperEl.appendChild(this.strokeScaleMenuContainerEl);
		}

		this.positionStrokeScaleMenu(bounds);
	}

	private createStrokeScaleMenuContainerEl(): HTMLElement {
		const containerEl = activeDocument.createElement("div");
		containerEl.classList.add("canvas-menu-container", "draw-in-canvas-stroke-scale-menu-container");

		const menuEl = activeDocument.createElement("div");
		menuEl.classList.add("canvas-menu", "draw-in-canvas-stroke-scale-menu");
		menuEl.append(
			this.createStrokeScaleButtonEl("grow"),
			this.createStrokeScaleButtonEl("shrink"),
			this.createSelectedStrokeLayerMenuEl(),
			this.createSelectedStrokeDeleteButtonEl(),
		);
		containerEl.appendChild(menuEl);
		this.syncColorPaletteExpandedState();
		this.syncStrokeSettingsPaletteExpandedState();

		return containerEl;
	}

	private createStrokeScaleButtonEl(direction: "grow" | "shrink"): HTMLButtonElement {
		const buttonEl = activeDocument.createElement("button");
		buttonEl.type = "button";
		buttonEl.classList.add("clickable-icon", "draw-in-canvas-stroke-action-button", "draw-in-canvas-stroke-scale-button");
		buttonEl.setAttribute("aria-label", direction === "grow" ? "Make selected drawing larger" : "Make selected drawing smaller");
		buttonEl.setAttribute("data-tooltip-position", "top");
		setIcon(buttonEl, direction === "grow" ? "plus" : "minus");

		this.strokeScaleMenuDisposers.push(
			this.addListener(buttonEl, "pointerdown", this.handleStrokeScaleButtonPointerDown),
			this.addListener(buttonEl, "click", (event: MouseEvent) => this.handleStrokeScaleButtonClick(event, direction)),
		);

		return buttonEl;
	}

	private createSelectedStrokeLayerMenuEl(): HTMLElement {
		const wrapperEl = activeDocument.createElement("div");
		wrapperEl.classList.add("draw-in-canvas-layer-menu", "draw-in-canvas-stroke-layer-menu");

		const buttonEl = activeDocument.createElement("button");
		buttonEl.type = "button";
		buttonEl.classList.add("clickable-icon", "draw-in-canvas-stroke-action-button", "draw-in-canvas-layer-menu-button");
		buttonEl.setAttribute("aria-label", "Layer selected drawing");
		buttonEl.setAttribute("aria-haspopup", "menu");
		buttonEl.setAttribute("aria-expanded", "false");
		buttonEl.setAttribute("data-tooltip-position", "top");
		setIcon(buttonEl, "layers");

		const submenuEl = activeDocument.createElement("div");
		submenuEl.classList.add("canvas-menu", "draw-in-canvas-layer-submenu");
		submenuEl.setAttribute("role", "menu");
		submenuEl.append(...STROKE_LAYER_ACTIONS.map((action) => this.createSelectedStrokeLayerButtonEl(action)));

		wrapperEl.append(buttonEl, submenuEl);
		this.strokeScaleMenuDisposers.push(
			this.addListener(buttonEl, "pointerdown", this.handleStrokeScaleButtonPointerDown),
			this.addListener(buttonEl, "click", (event: MouseEvent) => this.handleSelectedStrokeLayerMenuButtonClick(event, wrapperEl, buttonEl)),
		);

		return wrapperEl;
	}

	private createSelectedStrokeLayerButtonEl(action: LayerAction): HTMLButtonElement {
		const buttonConfig = STROKE_LAYER_BUTTON_CONFIGS[action];
		const buttonEl = activeDocument.createElement("button");
		buttonEl.type = "button";
		buttonEl.classList.add("clickable-icon", "draw-in-canvas-stroke-action-button", "draw-in-canvas-layer-submenu-button");
		buttonEl.disabled = !this.canReorderSelectedStrokes(action);
		buttonEl.setAttribute("aria-label", buttonConfig.label);
		buttonEl.setAttribute("data-tooltip-position", "top");
		buttonEl.setAttribute("role", "menuitem");
		setIcon(buttonEl, buttonConfig.icon);

		this.strokeScaleMenuDisposers.push(
			this.addListener(buttonEl, "pointerdown", this.handleStrokeScaleButtonPointerDown),
			this.addListener(buttonEl, "click", (event: MouseEvent) => this.handleSelectedStrokeLayerButtonClick(event, action)),
		);

		return buttonEl;
	}


	private createSelectedStrokeDeleteButtonEl(): HTMLButtonElement {
		const buttonEl = activeDocument.createElement("button");
		buttonEl.type = "button";
		buttonEl.classList.add("clickable-icon", "draw-in-canvas-stroke-action-button", "draw-in-canvas-stroke-delete-button");
		buttonEl.setAttribute("aria-label", "Delete selected stroke");
		buttonEl.setAttribute("data-tooltip-position", "top");
		setIcon(buttonEl, "trash-2");

		this.strokeScaleMenuDisposers.push(
			this.addListener(buttonEl, "pointerdown", this.handleStrokeScaleButtonPointerDown),
			this.addListener(buttonEl, "click", this.handleSelectedStrokeDeleteButtonClick),
		);

		return buttonEl;
	}

	private positionStrokeScaleMenu(bounds: StrokeBounds): void {
		if (!this.strokeScaleMenuContainerEl) {
			return;
		}

		const wrapperEl = this.findCanvasWrapperEl();
		const wrapperRect = wrapperEl.getBoundingClientRect();
		this.strokeScaleMenuContainerEl.style.setProperty(
			"--draw-in-canvas-stroke-scale-menu-max-width",
			formatCssPixels(Math.max(0, wrapperRect.width - STROKE_SCALE_MENU_MARGIN * 2)),
		);
		const menuSize = this.getStrokeScaleMenuSize();
		const centerX = (bounds.minX + bounds.maxX) / 2;
		const topClientPoint = this.canvasPositionToClientPoint({x: centerX, y: bounds.minY});
		const bottomClientPoint = this.canvasPositionToClientPoint({x: centerX, y: bounds.maxY});

		if (!topClientPoint || !bottomClientPoint) {
			return;
		}

		const minLeft = STROKE_SCALE_MENU_MARGIN;
		const maxLeft = Math.max(minLeft, wrapperRect.width - menuSize.width - STROKE_SCALE_MENU_MARGIN);
		const left = clamp(topClientPoint.x - wrapperRect.left - menuSize.width / 2, minLeft, maxLeft);
		const minTop = STROKE_SCALE_MENU_MARGIN;
		const maxTop = Math.max(minTop, wrapperRect.height - menuSize.height - STROKE_SCALE_MENU_MARGIN);
		const aboveTop = topClientPoint.y - wrapperRect.top - menuSize.height - STROKE_SCALE_MENU_GAP;
		const belowTop = bottomClientPoint.y - wrapperRect.top + STROKE_SCALE_MENU_GAP;
		const top = aboveTop < minTop && belowTop <= maxTop
			? belowTop
			: clamp(aboveTop, minTop, maxTop);

		this.setStrokeScaleMenuPosition(left, top);
	}

	private getStrokeScaleMenuSize(): {width: number; height: number} {
		const containerEl = this.strokeScaleMenuContainerEl;

		if (!containerEl) {
			return {
				width: STROKE_SCALE_MENU_FALLBACK_WIDTH,
				height: STROKE_SCALE_MENU_FALLBACK_HEIGHT,
			};
		}

		const menuRect = containerEl.querySelector<HTMLElement>(".draw-in-canvas-stroke-scale-menu")?.getBoundingClientRect();
		const containerRect = containerEl.getBoundingClientRect();
		const menuWidth = menuRect?.width ?? 0;
		const menuHeight = menuRect?.height ?? 0;

		return {
			width: menuWidth > 0 ? menuWidth : containerRect.width || STROKE_SCALE_MENU_FALLBACK_WIDTH,
			height: menuHeight > 0 ? menuHeight : containerRect.height || STROKE_SCALE_MENU_FALLBACK_HEIGHT,
		};
	}

	private setStrokeScaleMenuPosition(left: number, top: number): void {
		if (!this.strokeScaleMenuContainerEl) {
			return;
		}

		const leftCss = formatCssPixels(left);
		const topCss = formatCssPixels(top);

		if (this.strokeScaleMenuContainerEl.style.left === leftCss && this.strokeScaleMenuContainerEl.style.top === topCss) {
			return;
		}

		this.strokeScaleMenuContainerEl.setCssStyles({
			left: leftCss,
			top: topCss,
		});
	}

	private removeStrokeScaleMenu(): void {
		for (const dispose of this.strokeScaleMenuDisposers.splice(0)) {
			dispose();
		}

		this.strokeScaleMenuContainerEl?.remove();
		this.strokeScaleMenuContainerEl = null;
	}

	private readonly handleStrokeScaleButtonPointerDown = (event: PointerEvent): void => {
		event.preventDefault();
		event.stopPropagation();
	};

	private handleStrokeScaleButtonClick(event: MouseEvent, direction: "grow" | "shrink"): void {
		event.preventDefault();
		event.stopPropagation();

		if (!this.settings.allowTinyCanvasElements) {
			this.removeStrokeScaleMenu();
			return;
		}

		this.commitPendingSelectedStrokeRecolor();
		this.scaleSelectedStrokes(direction === "grow" ? 1.25 : 0.8);
	}

	private handleSelectedStrokeLayerMenuButtonClick(event: MouseEvent, wrapperEl: HTMLElement, buttonEl: HTMLButtonElement): void {
		event.preventDefault();
		event.stopPropagation();

		const isOpen = !wrapperEl.classList.contains("is-open");
		wrapperEl.classList.toggle("is-open", isOpen);
		buttonEl.setAttribute("aria-expanded", isOpen.toString());
	}



	private readonly handleSelectedStrokeDeleteButtonClick = (event: MouseEvent): void => {
		event.preventDefault();
		event.stopPropagation();
		this.commitPendingSelectedStrokeRecolor();
		this.deleteSelectedStrokes();
	};

	private handleSelectedStrokeLayerButtonClick(event: MouseEvent, action: LayerAction): void {
		event.preventDefault();
		event.stopPropagation();

		if (!this.settings.allowTinyCanvasElements) {
			this.removeStrokeScaleMenu();
			return;
		}

		this.reorderSelectedStrokes(action);
	}

	private canReorderSelectedStrokes(action: LayerAction): boolean {
		return hasLayerOrderChanged(this.getStrokeIds(), this.selectedStrokeIds, action);
	}

	private reorderSelectedStrokes(action: LayerAction): void {
		this.commitPendingSelectedStrokeRecolor();

		const selectedStrokeIds = this.getSelectedStrokeIds();
		const beforeStrokeIds = this.getStrokeIds();
		const afterStrokeIds = reorderIdsByLayerAction(beforeStrokeIds, selectedStrokeIds, action);

		if (selectedStrokeIds.length === 0 || areIdOrdersEqual(beforeStrokeIds, afterStrokeIds)) {
			return;
		}

		this.applyStrokeOrder(afterStrokeIds);
		this.renderStrokes();
		this.selectStrokes(selectedStrokeIds);
		this.pushHistory({
			type: "reorder-strokes",
			beforeStrokeIds,
			afterStrokeIds,
			selectedStrokeIds,
		});
		this.hasPendingSave = true;
		this.scheduleSave();
	}

	private scaleSelectedStrokes(scale: number): void {
		const selection = this.getSelectedStrokeBounds();
		const strokeIds = this.getSelectedStrokeIds();

		if (!selection || strokeIds.length === 0 || Math.abs(scale - 1) < RESIZE_SCALE_EPSILON) {
			return;
		}

		const origin = getBoundsCenter(selection.bounds);
		const resizedStrokeIds: string[] = [];

		for (const strokeId of strokeIds) {
			const stroke = this.findStroke(strokeId);

			if (!stroke) {
				continue;
			}

			this.scaleStroke(stroke, origin, scale);
			this.updateStrokeElement(stroke);
			resizedStrokeIds.push(strokeId);
		}

		if (resizedStrokeIds.length === 0) {
			this.renderSelectionBox();
			return;
		}

		this.selectStrokes(resizedStrokeIds);
		this.pushHistory({
			type: "resize-strokes",
			strokeIds: resizedStrokeIds,
			origin,
			scale,
		});
		this.hasPendingSave = true;
		this.scheduleSave();
	}

	private findResizeHandleAtPoint(point: StrokePoint): ResizeHandle | null {
		const selection = this.getSelectedStrokeBounds();

		if (!selection) {
			return null;
		}

		const bounds = expandBounds(selection.bounds, selection.padding);
		const hitRadius = this.getCanvasUnitsForScreenPixels(RESIZE_HANDLE_SIZE / 2 + RESIZE_HANDLE_HIT_PADDING);

		let closestHandle: ResizeHandle | null = null;
		let closestDistance = Number.POSITIVE_INFINITY;

		for (const handle of ["nw", "ne", "se", "sw"] as const) {
			const distance = distanceBetween(point, getResizeHandlePoint(bounds, handle));

			if (distance <= hitRadius && distance < closestDistance) {
				closestHandle = handle;
				closestDistance = distance;
			}
		}

		return closestHandle;
	}

	private getSelectedStrokeBounds(): SelectionBounds | null {
		if (this.selectedStrokeIds.size === 0) {
			return null;
		}

		let selectionBounds: StrokeBounds | null = null;
		const screenPadding = this.getCanvasUnitsForScreenPixels(SELECTION_PADDING);
		let padding = screenPadding;

		for (const strokeId of this.selectedStrokeIds) {
			const stroke = this.findStroke(strokeId);

			if (!stroke) {
				continue;
			}

			const bounds = this.getStrokeBounds(stroke);

			if (!bounds) {
				continue;
			}

			selectionBounds = selectionBounds ? mergeBounds(selectionBounds, bounds) : bounds;
			padding = Math.max(padding, stroke.width / 2 + screenPadding);
		}

		return selectionBounds ? {bounds: selectionBounds, padding} : null;
	}

	private isPointInSelectionBox(point: StrokePoint): boolean {
		const selection = this.getSelectedStrokeBounds();
		return selection ? isPointNearBounds(point, selection.bounds, selection.padding) : false;
	}

	private deleteSelectedStrokes(): void {
		this.commitPendingSelectedStrokeRecolor();
		const selectedEntries = this.drawingData.strokes
			.map((stroke, index) => ({stroke, index}))
			.filter(({stroke}) => this.selectedStrokeIds.has(stroke.id));

		if (selectedEntries.length === 0) {
			return;
		}

		this.pushHistory({
			type: "delete-strokes",
			strokes: selectedEntries.map(({stroke}) => cloneStroke(stroke)),
			indices: selectedEntries.map(({index}) => index),
		});
		this.removeStrokes(selectedEntries.map(({stroke}) => stroke.id));
		this.selectStrokes([]);
		this.hasPendingSave = true;
		this.scheduleSave();
	}

	private updateStrokeElement(stroke: CanvasStroke): void {
		if (!this.svgEl) {
			return;
		}

		const existingGroupEl = this.findStrokeGroupEl(stroke.id);

		if (!this.shouldRenderStroke(stroke)) {
			existingGroupEl?.remove();
			this.strokeGroupById.delete(stroke.id);
			this.renderVisibleStrokeElements();
			return;
		}

		if (existingGroupEl && this.selectedStrokeIds.has(stroke.id)) {
			existingGroupEl.replaceWith(this.createStrokeGroupEl(stroke));
			return;
		}

		this.renderVisibleStrokeElements();
	}

	private updateStrokePaintAttributes(stroke: CanvasStroke): void {
		this.invalidateRasterTilesForStroke(stroke);
		const pathEl = this.findVisibleStrokePathEl(stroke.id);

		if (!pathEl) {
			this.updateStrokeElement(stroke);
			return;
		}

		updateVisibleStrokePaintAttributes(pathEl, stroke.color);
	}

	private findVisibleStrokePathEl(strokeId: string): SVGPathElement | null {
		const groupEl = this.findStrokeGroupEl(strokeId);
		return groupEl?.querySelector<SVGPathElement>("path.draw-in-canvas-stroke") ?? null;
	}

	private pushHistory(action: DrawingHistoryAction): void {
		this.undoStack.push(cloneHistoryAction(action));

		if (this.undoStack.length > MAX_UNDO_HISTORY_ACTIONS) {
			this.undoStack.splice(0, this.undoStack.length - MAX_UNDO_HISTORY_ACTIONS);
		}

		this.redoStack.length = 0;
		this.syncCanvasUndoRedoButtons();
	}

	private applyHistoryAction(action: DrawingHistoryAction, direction: "undo" | "redo"): void {
		switch (action.type) {
			case "add-stroke":
				if (direction === "undo") {
					this.removeStrokes([action.stroke.id]);
					this.selectStrokes([]);
				} else {
					const stroke = cloneStroke(action.stroke);
					this.addStroke(stroke);
					this.updateStrokeElement(stroke);
					this.selectStrokes([stroke.id]);
				}

				break;

			case "clear-strokes":
				this.setStrokes(direction === "undo" ? cloneStrokes(action.strokes) : []);
				this.selectStrokes([]);
				this.renderStrokes();
				break;

			case "delete-strokes":
				if (direction === "undo") {
					this.insertStrokesAtIndices(action.strokes, action.indices);
					this.selectStrokes(action.strokes.map((stroke) => stroke.id));
					this.renderStrokes();
				} else {
					this.removeStrokes(action.strokes.map((stroke) => stroke.id));
					this.selectStrokes([]);
				}

				break;

			case "reorder-strokes": {
				const strokeIds = direction === "undo" ? action.beforeStrokeIds : action.afterStrokeIds;
				this.applyStrokeOrder(strokeIds);
				this.renderStrokes();
				this.selectStrokes(action.selectedStrokeIds);
				break;
			}

			case "move-stroke": {
				const stroke = this.findStroke(action.strokeId);

				if (stroke) {
					this.translateStroke(stroke, direction === "undo" ? negatePoint(action.delta) : action.delta);
					this.updateStrokeElement(stroke);
					this.selectStrokes([action.strokeId]);
				}

				break;
			}

			case "move-strokes": {
				const delta = direction === "undo" ? negatePoint(action.delta) : action.delta;
				const movedStrokeIds: string[] = [];

				for (const strokeId of action.strokeIds) {
					const stroke = this.findStroke(strokeId);

					if (!stroke) {
						continue;
					}

					this.translateStroke(stroke, delta);
					this.updateStrokeElement(stroke);
					movedStrokeIds.push(strokeId);
				}

				this.selectStrokes(movedStrokeIds);
				break;
			}

			case "resize-strokes": {
				const scale = direction === "undo" ? 1 / action.scale : action.scale;
				const resizedStrokeIds: string[] = [];

				for (const strokeId of action.strokeIds) {
					const stroke = this.findStroke(strokeId);

					if (!stroke) {
						continue;
					}

					this.scaleStroke(stroke, action.origin, scale);
					this.updateStrokeElement(stroke);
					resizedStrokeIds.push(strokeId);
				}

				this.selectStrokes(resizedStrokeIds);
				break;
			}


			case "recolor-strokes": {
				const recoloredStrokeIds: string[] = [];

				for (const change of action.changes) {
					const stroke = this.findStroke(change.strokeId);

					if (!stroke) {
						continue;
					}

					stroke.color = direction === "undo" ? change.previousColor : change.nextColor;
					this.updateStrokePaintAttributes(stroke);
					recoloredStrokeIds.push(change.strokeId);
				}

				this.selectStrokes(recoloredStrokeIds);
				break;
			}

			case "restyle-strokes": {
				const restyledStrokeIds: string[] = [];

				for (const change of action.changes) {
					const stroke = this.findStroke(change.strokeId);

					if (!stroke) {
						continue;
					}

					this.applyStrokeStyle(stroke, direction === "undo" ? change.previousStyle : change.nextStyle);
					restyledStrokeIds.push(change.strokeId);
				}

				this.selectStrokes(restyledStrokeIds);
				break;
			}

			default:
				assertNever(action);
		}
	}

	private findStroke(strokeId: string): CanvasStroke | null {
		return this.strokeById.get(strokeId) ?? null;
	}

	private findStrokeAtPoint(point: StrokePoint): CanvasStroke | null {
		const hitTargetPadding = this.getCanvasUnitsForScreenPixels(HIT_TARGET_PADDING);
		const minHitTargetSize = this.getCanvasUnitsForScreenPixels(MIN_HIT_TARGET_SIZE);
		const queryRadius = Math.max(hitTargetPadding, minHitTargetSize) / 2;
		const candidateStrokeIds = this.strokeSpatialIndex.queryBounds(
			getPointSpatialQueryBounds(point, queryRadius),
			"descending",
		);

		for (const strokeId of candidateStrokeIds) {
			const stroke = this.findStroke(strokeId);

			if (!stroke) {
				continue;
			}

			const hitThreshold = Math.max(stroke.width + hitTargetPadding, minHitTargetSize) / 2;
			const bounds = this.getStrokeBounds(stroke);

			if (!bounds || !isPointNearBounds(point, bounds, hitThreshold)) {
				continue;
			}

			if (distanceToPolyline(point, stroke.points, hitThreshold) <= hitThreshold) {
				return stroke;
			}
		}

		return null;
	}

	private findStrokesAtPoint(point: StrokePoint): CanvasStroke[] {
		const hitTargetPadding = this.getCanvasUnitsForScreenPixels(HIT_TARGET_PADDING);
		const minHitTargetSize = this.getCanvasUnitsForScreenPixels(MIN_HIT_TARGET_SIZE);
		const queryRadius = Math.max(hitTargetPadding, minHitTargetSize) / 2;
		const candidateStrokeIds = this.strokeSpatialIndex.queryBounds(
			getPointSpatialQueryBounds(point, queryRadius),
			"descending",
		);
		const hitStrokes: CanvasStroke[] = [];

		for (const strokeId of candidateStrokeIds) {
			const stroke = this.findStroke(strokeId);

			if (!stroke) {
				continue;
			}

			const hitThreshold = Math.max(stroke.width + hitTargetPadding, minHitTargetSize) / 2;
			const bounds = this.getStrokeBounds(stroke);

			if (!bounds || !isPointNearBounds(point, bounds, hitThreshold)) {
				continue;
			}

			if (distanceToPolyline(point, stroke.points, hitThreshold) <= hitThreshold) {
				hitStrokes.push(stroke);
			}
		}

		return hitStrokes;
	}

	private removeStroke(strokeId: string): void {
		const stroke = this.findStroke(strokeId);

		if (stroke) {
			this.invalidateRasterTilesForStroke(stroke);
		}

		this.strokePathCache.invalidateStroke(strokeId);
		const strokeIndex = this.drawingData.strokes.findIndex((stroke) => stroke.id === strokeId);

		if (strokeIndex !== -1) {
			this.drawingData.strokes.splice(strokeIndex, 1);
		}

		this.strokeById.delete(strokeId);
		this.strokeBoundsById.delete(strokeId);
		this.strokeSpatialIndex.remove(strokeId);
		this.strokeSpatialIndex.setOrder(this.getStrokeIds());
		this.findStrokeGroupEl(strokeId)?.remove();
		this.strokeGroupById.delete(strokeId);
	}

	private findStrokeGroupEl(strokeId: string): SVGGElement | null {
		const groupEl = this.strokeGroupById.get(strokeId);

		if (!groupEl?.isConnected) {
			this.strokeGroupById.delete(strokeId);
			return null;
		}

		return groupEl;
	}

	private rebuildStrokeIndex(): void {
		this.clearRasterTileCache();
		this.strokePathCache.clear();
		this.strokeById.clear();
		this.strokeBoundsById.clear();
		const spatialEntries: StrokeSpatialIndexEntry[] = [];

		for (let order = 0; order < this.drawingData.strokes.length; order++) {
			const stroke = this.drawingData.strokes[order];

			if (!stroke) {
				continue;
			}

			this.strokeById.set(stroke.id, stroke);
			const bounds = this.setStrokeBounds(stroke);

			if (bounds) {
				spatialEntries.push({
					id: stroke.id,
					bounds: getStrokeSpatialIndexBounds(bounds, stroke.width),
					order,
				});
			}
		}

		this.strokeSpatialIndex.rebuild(spatialEntries);
	}

	private setStrokes(strokes: CanvasStroke[]): void {
		this.drawingData.strokes = strokes;
		this.rebuildStrokeIndex();
	}

	private getStrokeIds(): string[] {
		return this.drawingData.strokes.map((stroke) => stroke.id);
	}

	private applyStrokeOrder(strokeIds: readonly string[]): void {
		this.drawingData.strokes = orderItemsByIds(this.drawingData.strokes, strokeIds);
		this.clearRasterTileCache();
		this.strokeSpatialIndex.setOrder(this.getStrokeIds());
	}

	private addStroke(stroke: CanvasStroke): void {
		this.strokePathCache.invalidateStroke(stroke.id);
		this.drawingData.strokes.push(stroke);
		this.strokeById.set(stroke.id, stroke);
		const bounds = this.setStrokeBounds(stroke);

		if (bounds) {
			this.strokeSpatialIndex.set(stroke.id, getStrokeSpatialIndexBounds(bounds, stroke.width), this.drawingData.strokes.length - 1);

			if (stroke !== this.activeStroke) {
				this.invalidateRasterTilesForStrokeGeometries([{bounds, strokeWidth: stroke.width}]);
			}
		}
	}

	private removeStrokes(strokeIds: readonly string[]): void {
		this.invalidateRasterTilesForStrokeGeometries(strokeIds
			.map((strokeId): RasterTileInvalidationGeometry | null => {
				const stroke = this.findStroke(strokeId);
				return stroke ? {bounds: this.getStrokeBounds(stroke), strokeWidth: stroke.width} : null;
			})
			.filter(isPresent));

		for (const strokeId of strokeIds) {
			this.strokePathCache.invalidateStroke(strokeId);
		}
		const strokeIdSet = new Set(strokeIds);
		this.drawingData.strokes = this.drawingData.strokes.filter((stroke) => !strokeIdSet.has(stroke.id));

		for (const strokeId of strokeIdSet) {
			this.strokeById.delete(strokeId);
			this.strokeBoundsById.delete(strokeId);
			this.strokeSpatialIndex.remove(strokeId);
			this.findStrokeGroupEl(strokeId)?.remove();
			this.strokeGroupById.delete(strokeId);
			this.selectedStrokeIds.delete(strokeId);
		}

		this.strokeSpatialIndex.setOrder(this.getStrokeIds());
		this.renderSelectionBox();
	}

	private insertStrokesAtIndices(strokes: readonly CanvasStroke[], indices: readonly number[]): void {
		for (let index = 0; index < strokes.length; index++) {
			const sourceStroke = strokes[index];

			if (!sourceStroke) {
				continue;
			}

			const stroke = cloneStroke(sourceStroke);
			const insertIndex = Math.max(0, Math.min(indices[index] ?? this.drawingData.strokes.length, this.drawingData.strokes.length));

			this.drawingData.strokes.splice(insertIndex, 0, stroke);
		}

		this.rebuildStrokeIndex();
	}

	private getStrokeBounds(stroke: CanvasStroke): StrokeBounds | null {
		return this.strokeBoundsById.get(stroke.id) ?? this.setStrokeBounds(stroke);
	}

	private setStrokeBounds(stroke: CanvasStroke): StrokeBounds | null {
		const bounds = getStrokeBounds(stroke);

		if (bounds) {
			this.strokeBoundsById.set(stroke.id, bounds);
		} else {
			this.strokeBoundsById.delete(stroke.id);
		}

		return bounds;
	}

	private translateStroke(stroke: CanvasStroke, delta: StrokePoint): void {
		const previousBounds = this.strokeBoundsById.get(stroke.id) ?? this.setStrokeBounds(stroke);
		const previousWidth = stroke.width;
		this.strokePathCache.invalidateStroke(stroke.id);
		translatePointsInPlace(stroke.points, delta);

		const nextBounds = previousBounds ? translateBounds(previousBounds, delta) : this.setStrokeBounds(stroke);

		if (nextBounds) {
			this.strokeBoundsById.set(stroke.id, nextBounds);
			this.strokeSpatialIndex.updateBounds(stroke.id, getStrokeSpatialIndexBounds(nextBounds, stroke.width));
		} else {
			this.strokeSpatialIndex.remove(stroke.id);
		}

		this.invalidateRasterTilesForStrokeGeometries([
			{bounds: previousBounds, strokeWidth: previousWidth},
			{bounds: nextBounds, strokeWidth: stroke.width},
		]);
	}

	private scaleStroke(stroke: CanvasStroke, origin: StrokePoint, scale: number): void {
		const previousBounds = this.strokeBoundsById.get(stroke.id) ?? this.setStrokeBounds(stroke);
		const previousWidth = stroke.width;
		this.strokePathCache.invalidateStroke(stroke.id);
		scalePointsInPlace(stroke.points, origin, scale);
		stroke.width = Math.max(MIN_SCALED_STROKE_WIDTH, roundCoordinate(stroke.width * scale));

		const nextBounds = previousBounds ? scaleBounds(previousBounds, origin, scale) : this.setStrokeBounds(stroke);

		if (nextBounds) {
			this.strokeBoundsById.set(stroke.id, nextBounds);
			this.strokeSpatialIndex.updateBounds(stroke.id, getStrokeSpatialIndexBounds(nextBounds, stroke.width));
		} else {
			this.strokeSpatialIndex.remove(stroke.id);
		}

		this.invalidateRasterTilesForStrokeGeometries([
			{bounds: previousBounds, strokeWidth: previousWidth},
			{bounds: nextBounds, strokeWidth: stroke.width},
		]);
	}

	private applyStrokeDragTransform(dragState: StrokeDragState, delta: StrokePoint): void {
		const transform = translateToTransform(delta);
		for (const strokeGroupEl of dragState.strokeGroupEls) {
			strokeGroupEl.setAttribute("transform", transform);
		}

		this.selectionBoxEl?.setAttribute("transform", transform);
		for (const handleEl of this.selectionHandleEls) {
			handleEl.setAttribute("transform", transform);
		}

		const selection = this.getSelectedStrokeBounds();

		if (selection) {
			this.positionStrokeScaleMenu(translateBounds(expandBounds(selection.bounds, selection.padding), delta));
		}
	}

	private clearStrokeDragTransform(dragState: StrokeDragState): void {
		for (const strokeGroupEl of dragState.strokeGroupEls) {
			strokeGroupEl.removeAttribute("transform");
		}

		this.selectionBoxEl?.removeAttribute("transform");
		for (const handleEl of this.selectionHandleEls) {
			handleEl.removeAttribute("transform");
		}
	}

	private applyStrokeResizeTransform(resizeState: StrokeResizeState, scale: number): void {
		const transform = scaleToTransform(resizeState.origin, scale);

		for (const strokeGroupEl of resizeState.strokeGroupEls) {
			strokeGroupEl.setAttribute("transform", transform);
		}

		this.selectionBoxEl?.setAttribute("transform", transform);

		for (const handleEl of this.selectionHandleEls) {
			handleEl.setAttribute("transform", transform);
		}

		const selection = this.getSelectedStrokeBounds();

		if (selection) {
			this.positionStrokeScaleMenu(scaleBounds(expandBounds(selection.bounds, selection.padding), resizeState.origin, scale));
		}
	}

	private clearStrokeResizeTransform(resizeState: StrokeResizeState): void {
		for (const strokeGroupEl of resizeState.strokeGroupEls) {
			strokeGroupEl.removeAttribute("transform");
		}

		this.selectionBoxEl?.removeAttribute("transform");

		for (const handleEl of this.selectionHandleEls) {
			handleEl.removeAttribute("transform");
		}
	}

	private clientPointToCanvasPoint(event: PointerEvent): StrokePoint | null {
		return this.createCanvasPointMapper()?.(event) ?? null;
	}

	private canvasPositionToClientPoint(position: {x: number; y: number}): {x: number; y: number} | null {
		const nativePoint = getNativeClientPointFromCanvasPosition(this.getNativeCanvas(), position);

		if (nativePoint) {
			return nativePoint;
		}

		if (!this.svgEl) {
			return null;
		}

		const matrix = this.svgEl.getScreenCTM();

		if (!matrix) {
			return null;
		}

		const point = this.svgEl.createSVGPoint();
		point.x = position.x;
		point.y = position.y;
		const clientPoint = point.matrixTransform(matrix);
		return {x: clientPoint.x, y: clientPoint.y};
	}

	private createCanvasPointMapper(): CanvasPointMapper | null {
		const svgEl = this.svgEl;

		if (!svgEl) {
			return null;
		}

		const nativeCanvas = this.getNativeCanvas();

		return (event: PointerEvent) => {
			const nativePoint = getNativeCanvasPointFromEvent(nativeCanvas, event);

			if (nativePoint) {
				return createStrokePoint(nativePoint.x, nativePoint.y, event);
			}

			// The native conversion almost always succeeds, so the fallback matrix is
			// computed lazily per use instead of eagerly per pointermove. Keeping it
			// fresh also keeps pan/zoom mid-stroke correct on this rare path.
			const matrix = svgEl.getScreenCTM();

			if (matrix) {
				const inverseMatrix = matrix.inverse();
				const point = svgEl.createSVGPoint();
				point.x = event.clientX;
				point.y = event.clientY;
				const canvasPoint = point.matrixTransform(inverseMatrix);
				return createStrokePoint(canvasPoint.x, canvasPoint.y, event);
			}

			const rect = svgEl.getBoundingClientRect();
			return createStrokePoint(event.clientX - rect.left, event.clientY - rect.top, event);
		};
	}

	private scheduleSave(): void {
		this.hasPendingSave = true;

		if (this.saveTimeoutId !== null) {
			window.clearTimeout(this.saveTimeoutId);
		}

		this.saveTimeoutId = window.setTimeout(() => {
			this.saveTimeoutId = null;
			void this.saveNow();
		}, SAVE_DEBOUNCE_MS);
	}

	private async saveNow(): Promise<void> {
		if (this.saveInFlight) {
			return;
		}

		this.saveInFlight = true;

		try {
			while (this.hasPendingSave) {
				this.hasPendingSave = false;
				this.pendingSelfWriteCount++;

				try {
					await saveCanvasDrawingData(this.app, this.target.file, this.drawingData, this.canvasDocumentCache);
				} catch (error) {
					this.pendingSelfWriteCount--;
					this.canvasDocumentCache.canvasDocument = null;
					this.hasPendingSave = true;
					console.error("Draw in canvas could not save strokes", error);
					new Notice("Draw in canvas could not save strokes. See console for details.");
					break;
				}
			}
		} finally {
			this.saveInFlight = false;
		}
	}

	private findViewContentEl(): HTMLElement {
		return this.target.containerEl.querySelector<HTMLElement>(".view-content") ?? this.target.containerEl;
	}

	private findCanvasWrapperEl(): HTMLElement {
		return this.target.containerEl.querySelector<HTMLElement>(".canvas-wrapper") ?? this.findViewContentEl();
	}

	private findCanvasWorldEl(): HTMLElement {
		return this.target.containerEl.querySelector<HTMLElement>(".canvas") ?? this.findViewContentEl();
	}

	private syncTinyControlScale(): boolean {
		if (!this.settings.allowTinyCanvasElements) {
			const hadControlScale = this.tinyControlScaleWrapperEl !== null || this.tinyControlScaleKey !== "";
			this.clearTinyControlScale();
			return hadControlScale;
		}

		const wrapperEl = this.findCanvasWrapperEl();

		if (this.tinyControlScaleWrapperEl && this.tinyControlScaleWrapperEl !== wrapperEl) {
			this.clearTinyControlScale();
		}

		const canvasUnitsPerPixel = this.getCanvasUnitsForScreenPixels(1);
		const edgeVisualScale = getTinyCanvasEdgeVisualScale(canvasUnitsPerPixel);
		const scaleKey = formatSvgLength(canvasUnitsPerPixel);

		wrapperEl.classList.add(TINY_CONTROL_SCALE_CLASS);

		if (this.tinyControlScaleWrapperEl === wrapperEl && this.tinyControlScaleKey === scaleKey) {
			this.syncNativeCanvasEdgeEndpoints(edgeVisualScale);
			return false;
		}

		wrapperEl.setCssProps({
			"--draw-in-canvas-tiny-border-width": formatCssPixels(TINY_CONTROL_BORDER_WIDTH * canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-card-shadow-y": formatCssPixels(TINY_CONTROL_CARD_SHADOW_Y * canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-card-shadow-blur": formatCssPixels(TINY_CONTROL_CARD_SHADOW_BLUR * canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-card-shadow-spread": formatCssPixels(TINY_CONTROL_CARD_SHADOW_SPREAD * canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-focus-spread": formatCssPixels(TINY_CONTROL_FOCUS_SPREAD * canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-resizer-size": formatCssPixels(TINY_CONTROL_RESIZER_SIZE * canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-resizer-half": formatCssPixels(TINY_CONTROL_RESIZER_SIZE * canvasUnitsPerPixel / 2),
			"--draw-in-canvas-tiny-resizer-offset": formatCssPixels(-TINY_CONTROL_RESIZER_SIZE * canvasUnitsPerPixel / 2),
			"--draw-in-canvas-tiny-connection-border": formatCssPixels(TINY_CONTROL_CONNECTION_BORDER_WIDTH * canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-connection-native-border": formatCssPixels(TINY_CONTROL_CONNECTION_BORDER_WIDTH),
			"--draw-in-canvas-tiny-connection-native-size": formatCssPixels(TINY_CONTROL_CONNECTION_POINT_SIZE),
			"--draw-in-canvas-tiny-connection-scale": formatSvgLength(canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-connection-size": formatCssPixels(TINY_CONTROL_CONNECTION_POINT_SIZE * canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-connection-half": formatCssPixels(TINY_CONTROL_CONNECTION_POINT_SIZE * canvasUnitsPerPixel / 2),
			"--draw-in-canvas-tiny-edge-width": formatCssPixels(TINY_CONTROL_EDGE_WIDTH * edgeVisualScale),
			"--draw-in-canvas-tiny-edge-focus-width": formatCssPixels(TINY_CONTROL_EDGE_FOCUS_WIDTH * edgeVisualScale),
			"--draw-in-canvas-tiny-edge-hit-width": formatCssPixels(TINY_CONTROL_EDGE_HIT_WIDTH * canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-edge-arrow-scale": formatSvgLength(edgeVisualScale),
			"--draw-in-canvas-tiny-snap-line-width": formatCssPixels(TINY_CONTROL_SNAP_LINE_WIDTH * canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-snap-point-scale": formatSvgLength(canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-selection-border-width": formatCssPixels(TINY_CONTROL_SELECTION_BORDER_WIDTH * canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-group-selection-border-width": formatCssPixels(TINY_CONTROL_GROUP_SELECTION_BORDER_WIDTH * canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-group-selection-radius": formatCssPixels(TINY_CONTROL_GROUP_SELECTION_RADIUS * canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-label-gap": formatCssPixels(-TINY_CONTROL_LABEL_GAP * canvasUnitsPerPixel),
			"--draw-in-canvas-tiny-label-scale": formatSvgLength(canvasUnitsPerPixel),
		});
		this.syncNativeCanvasEdgeEndpoints(edgeVisualScale);
		this.tinyControlScaleWrapperEl = wrapperEl;
		this.tinyControlScaleKey = scaleKey;
		return true;
	}


	private syncNativeCanvasEdgeEndpoints(arrowScale: number): void {
		this.pruneNativeEdgePathOverrides();
		const pathGroupEls = Array.from(this.target.containerEl.querySelectorAll<SVGGElement>(".canvas-edges g"))
			.filter((groupEl) => groupEl.querySelector("path.canvas-display-path"));
		const arrowGroupEls = Array.from(this.target.containerEl.querySelectorAll<SVGPolygonElement>(".canvas-edges polygon.canvas-path-end"))
			.map((polygonEl) => polygonEl.parentNode)
			.filter((node): node is SVGGElement => node instanceof SVGGElement);
		const edgeCount = Math.min(pathGroupEls.length, arrowGroupEls.length);

		for (let index = 0; index < edgeCount; index++) {
			const pathGroupEl = pathGroupEls[index];
			const arrowGroupEl = arrowGroupEls[index];

			if (!pathGroupEl || !arrowGroupEl) {
				continue;
			}

			const arrowBasePoint = getCanvasEdgeArrowBasePoint(arrowGroupEl, arrowScale);

			if (!arrowBasePoint) {
				continue;
			}

			for (const pathEl of Array.from(pathGroupEl.querySelectorAll<SVGPathElement>("path.canvas-display-path, path.canvas-interaction-path"))) {
				const pathData = pathEl.getAttribute("d");
				const nextPathData = replaceFinalSvgCoordinatePair(pathData, arrowBasePoint);

				if (nextPathData && nextPathData !== pathData) {
					this.storeNativeEdgePathOverride(pathEl, pathData, nextPathData);
					pathEl.setAttribute("d", nextPathData);
				}
			}
		}
	}

	private storeNativeEdgePathOverride(pathEl: SVGPathElement, pathData: string | null, nextPathData: string): void {
		const existingOverride = this.nativeEdgePathOverrides.get(pathEl);
		const originalPathData = existingOverride && pathData === existingOverride.patchedPathData
			? existingOverride.originalPathData
			: pathData;

		this.nativeEdgePathOverrides.set(pathEl, {
			originalPathData,
			patchedPathData: nextPathData,
		});
	}

	private restoreNativeEdgePathOverrides(): void {
		for (const [pathEl, override] of this.nativeEdgePathOverrides) {
			if (pathEl.isConnected && pathEl.getAttribute("d") === override.patchedPathData) {
				if (override.originalPathData === null) {
					pathEl.removeAttribute("d");
				} else {
					pathEl.setAttribute("d", override.originalPathData);
				}
			}
		}

		this.nativeEdgePathOverrides.clear();
	}

	private pruneNativeEdgePathOverrides(): void {
		for (const pathEl of this.nativeEdgePathOverrides.keys()) {
			if (!pathEl.isConnected) {
				this.nativeEdgePathOverrides.delete(pathEl);
			}
		}
	}

	private clearTinyControlScale(): void {
		const wrapperEl = this.tinyControlScaleWrapperEl;
		this.restoreNativeEdgePathOverrides();

		if (wrapperEl) {
			wrapperEl.classList.remove(TINY_CONTROL_SCALE_CLASS);
			removeCssProperties(wrapperEl, [
				"--draw-in-canvas-tiny-border-width",
				"--draw-in-canvas-tiny-card-shadow-y",
				"--draw-in-canvas-tiny-card-shadow-blur",
				"--draw-in-canvas-tiny-card-shadow-spread",
				"--draw-in-canvas-tiny-focus-spread",
				"--draw-in-canvas-tiny-resizer-size",
				"--draw-in-canvas-tiny-resizer-half",
				"--draw-in-canvas-tiny-resizer-offset",
				"--draw-in-canvas-tiny-connection-border",
				"--draw-in-canvas-tiny-connection-native-border",
				"--draw-in-canvas-tiny-connection-native-size",
				"--draw-in-canvas-tiny-connection-scale",
				"--draw-in-canvas-tiny-connection-size",
				"--draw-in-canvas-tiny-connection-half",
				"--draw-in-canvas-tiny-edge-width",
				"--draw-in-canvas-tiny-edge-focus-width",
				"--draw-in-canvas-tiny-edge-hit-width",
				"--draw-in-canvas-tiny-edge-arrow-scale",
				"--draw-in-canvas-tiny-snap-line-width",
				"--draw-in-canvas-tiny-snap-point-scale",
				"--draw-in-canvas-tiny-selection-border-width",
				"--draw-in-canvas-tiny-group-selection-border-width",
				"--draw-in-canvas-tiny-group-selection-radius",
				"--draw-in-canvas-tiny-label-gap",
				"--draw-in-canvas-tiny-label-scale",
			]);
		}

		this.tinyControlScaleWrapperEl = null;
		this.tinyControlScaleKey = "";
	}

	private getCanvasUnitsForScreenPixels(pixels: number): number {
		return pixels / this.getCanvasScreenScale();
	}

	private getCanvasScreenScale(): number {
		const nativeScale = getNativeCanvasScreenScale(this.getNativeCanvas());

		if (nativeScale !== null) {
			return nativeScale;
		}

		const matrix = this.svgEl?.getScreenCTM();
		return matrix ? getSvgScreenScale(matrix) : 1;
	}

	private getNativeCanvas(): NativeCanvasViewport | null | undefined {
		return (this.target.view as CanvasViewWithCanvasViewport).canvas;
	}

	private observeDrawingInputPointerType(event: PointerEvent): void {
		const didDetectPen = this.stylusPriorityPalmRejection.observePointerType(event.pointerType);

		if (didDetectPen && this.settings.palmRejection) {
			this.discardActiveTouchStroke();
		}
	}

	private shouldRejectPalmInput(event: PointerEvent): boolean {
		return this.settings.palmRejection && !this.stylusPriorityPalmRejection.shouldAcceptPointerType(event.pointerType);
	}

	private discardActiveTouchStroke(): void {
		if (!this.activeStroke || this.activeStrokePointerType !== "touch") {
			return;
		}

		const activeStroke = this.activeStroke;
		const activePointerId = this.activeStrokePointerId;
		this.cancelActiveStrokePreviewUpdate();
		this.removeStroke(activeStroke.id);
		this.activeStrokeGroupEl?.remove();
		this.activeStroke = null;
		this.activeStrokeGroupEl = null;
		this.activeStrokePathEl = null;
		this.activeStrokePointerId = null;
		this.activeStrokePointerType = null;
		this.activeStrokeHasPressure = false;
		this.resetActiveStrokePreviewState();

		if (activePointerId !== null && this.captureEl?.hasPointerCapture(activePointerId)) {
			this.captureEl.releasePointerCapture(activePointerId);
		}
	}

	private hideStaleElements(): void {
		const ownedElements = new Set<Element>();

		if (this.captureEl) {
			ownedElements.add(this.captureEl);
		}

		if (this.svgEl) {
			ownedElements.add(this.svgEl);
		}

		if (this.toolbarGroupEl) {
			ownedElements.add(this.toolbarGroupEl);
		}

		if (this.colorPaletteEl) {
			ownedElements.add(this.colorPaletteEl);
		}

		if (this.strokeSettingsPaletteEl) {
			ownedElements.add(this.strokeSettingsPaletteEl);
		}

		if (this.brushControlsEl) {
			ownedElements.add(this.brushControlsEl);
		}

		for (const element of this.nativeElementScaleControls.getOwnedElements()) {
			ownedElements.add(element);
		}

		if (this.strokeScaleMenuContainerEl) {
			ownedElements.add(this.strokeScaleMenuContainerEl);
		}

		hideStaleDrawInCanvasElements(this.target.containerEl, ownedElements);
	}

	private ensurePositioned(element: HTMLElement): void {
		if (getComputedStyle(element).position !== "static") {
			return;
		}

		this.positionedEl = element;
		this.previousPosition = element.style.position;
		element.setCssStyles({position: "relative"});
	}

	private addListener<T extends Event>(
		element: EventTarget,
		type: string,
		listener: (event: T) => void,
		options?: AddEventListenerOptions | boolean,
	): () => void {
		const eventListener = listener as EventListener;
		element.addEventListener(type, eventListener, options);
		return () => element.removeEventListener(type, eventListener, options);
	}
}

function getSvgPathFromStroke(points: readonly [number, number][], closed = true): string {
	const pointCount = points.length;

	if (pointCount < 4) {
		return "";
	}

	let firstPoint = points[0];
	let controlPoint = points[1];
	const nextPoint = points[2];

	if (!firstPoint || !controlPoint || !nextPoint) {
		return "";
	}

	let path = `M${formatSvgNumber(firstPoint[0])},${formatSvgNumber(firstPoint[1])} Q${formatSvgNumber(controlPoint[0])},${formatSvgNumber(controlPoint[1])} ${formatSvgNumber(average(controlPoint[0], nextPoint[0]))},${formatSvgNumber(average(controlPoint[1], nextPoint[1]))} T`;

	for (let index = 2, max = pointCount - 1; index < max; index++) {
		firstPoint = points[index];
		controlPoint = points[index + 1];

		if (!firstPoint || !controlPoint) {
			continue;
		}

		path += `${formatSvgNumber(average(firstPoint[0], controlPoint[0]))},${formatSvgNumber(average(firstPoint[1], controlPoint[1]))} `;
	}

	return closed ? `${path}Z` : path;
}

function average(a: number, b: number): number {
	return (a + b) / 2;
}

function formatSvgNumber(value: number): string {
	return roundCoordinate(value).toString();
}

function formatSvgLength(value: number): string {
	return Number(value.toFixed(6)).toString();
}

function formatCssPixels(value: number): string {
	return `${formatSvgLength(value)}px`;
}

function removeCssProperties(element: HTMLElement, propertyNames: readonly string[]): void {
	for (const propertyName of propertyNames) {
		element.style.removeProperty(propertyName);
	}
}

function getCanvasEdgeArrowBasePoint(arrowGroupEl: SVGGElement, arrowScale: number): StrokePoint | null {
	const polygonEl = arrowGroupEl.querySelector<SVGPolygonElement>("polygon.canvas-path-end");
	const svgEl = arrowGroupEl.ownerSVGElement;
	const matrix = arrowGroupEl.getCTM();
	const arrowLength = polygonEl ? getSvgPolygonVerticalLength(polygonEl) : null;

	if (!svgEl || !matrix || arrowLength === null) {
		return null;
	}

	const point = svgEl.createSVGPoint();
	point.x = 0;
	point.y = arrowLength * arrowScale;
	const transformedPoint = point.matrixTransform(matrix);

	if (!Number.isFinite(transformedPoint.x) || !Number.isFinite(transformedPoint.y)) {
		return null;
	}

	return {
		x: roundCoordinate(transformedPoint.x),
		y: roundCoordinate(transformedPoint.y),
	};
}

function getSvgPolygonVerticalLength(polygonEl: SVGPolygonElement): number | null {
	if (polygonEl.points.numberOfItems === 0) {
		return null;
	}

	let minY = Number.POSITIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;

	for (let index = 0; index < polygonEl.points.numberOfItems; index++) {
		const point = polygonEl.points.getItem(index);
		minY = Math.min(minY, point.y);
		maxY = Math.max(maxY, point.y);
	}

	const length = maxY - minY;
	return Number.isFinite(length) && length > 0 ? length : null;
}

function replaceFinalSvgCoordinatePair(pathData: string | null, point: StrokePoint): string | null {
	if (!pathData) {
		return null;
	}

	const numberPattern = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?`;
	const finalCoordinatePattern = new RegExp(`(${numberPattern})([\\s,]+)(${numberPattern})(\\s*)$`, "i");
	let didReplace = false;
	const nextPathData = pathData.replace(finalCoordinatePattern, (_match, _x: string, separator: string, _y: string, trailingWhitespace: string) => {
		didReplace = true;
		return `${formatSvgLength(point.x)}${separator}${formatSvgLength(point.y)}${trailingWhitespace}`;
	});

	return didReplace ? nextPathData : null;
}

function shouldRerenderForSettingsChange(_previousSettings: DrawInCanvasSettings, _nextSettings: DrawInCanvasSettings): boolean {
	// Handwriting settings are captured per stroke, so brush changes should only affect future strokes.
	return false;
}

function getFreehandSliderSettingKeys(): FreehandSliderSetting[] {
	return Object.keys(FREEHAND_SLIDER_SETTINGS) as FreehandSliderSetting[];
}

function getFreehandSliderSetting(value: string | undefined): FreehandSliderSetting | null {
	if (!value) {
		return null;
	}

	return Object.prototype.hasOwnProperty.call(FREEHAND_SLIDER_SETTINGS, value) ? value as FreehandSliderSetting : null;
}

function formatFreehandSliderValue(setting: FreehandSliderSetting, value: number): string {
	const slider = FREEHAND_SLIDER_SETTINGS[setting];
	return slider.step < 1 ? value.toFixed(2) : Math.round(value).toString();
}

function getStrokeHandwritingSliderValue(handwriting: CanvasStrokeStyle["handwriting"], setting: FreehandSliderSetting): number {
	switch (setting) {
		case "strokeThinning":
			return normalizeFreehandSliderValue(setting, handwriting.thinning);

		case "strokeStreamline":
			return normalizeFreehandSliderValue(setting, handwriting.streamline);

		case "strokeSmoothing":
			return normalizeFreehandSliderValue(setting, handwriting.smoothing);

		case "strokeTaperStart":
			return normalizeFreehandSliderValue(setting, handwriting.taperStart);

		case "strokeTaperEnd":
			return normalizeFreehandSliderValue(setting, handwriting.taperEnd);

		default:
			return assertNever(setting);
	}
}

function getStrokeHandwritingWithSliderValue(
	handwriting: CanvasStrokeStyle["handwriting"],
	setting: FreehandSliderSetting,
	value: number,
): CanvasStrokeStyle["handwriting"] {
	const nextValue = normalizeFreehandSliderValue(setting, value);

	switch (setting) {
		case "strokeThinning":
			return {...handwriting, thinning: nextValue};

		case "strokeStreamline":
			return {...handwriting, streamline: nextValue};

		case "strokeSmoothing":
			return {...handwriting, smoothing: nextValue};

		case "strokeTaperStart":
			return {...handwriting, taperStart: nextValue};

		case "strokeTaperEnd":
			return {...handwriting, taperEnd: nextValue};

		default:
			return assertNever(setting);
	}
}

function getDefaultStrokeHandwriting(enabled: boolean): CanvasStrokeStyle["handwriting"] {
	return {
		enabled,
		thinning: FREEHAND_SLIDER_SETTINGS.strokeThinning.defaultValue,
		streamline: FREEHAND_SLIDER_SETTINGS.strokeStreamline.defaultValue,
		smoothing: FREEHAND_SLIDER_SETTINGS.strokeSmoothing.defaultValue,
		taperStart: FREEHAND_SLIDER_SETTINGS.strokeTaperStart.defaultValue,
		taperEnd: FREEHAND_SLIDER_SETTINGS.strokeTaperEnd.defaultValue,
	};
}

function getBrushSliderSetting(value: string | undefined): BrushSliderSetting | null {
	return value === "size" || value === "opacity" ? value : null;
}

function getBrushSliderBounds(setting: BrushSliderSetting): {min: number; max: number; step: number} {
	return setting === "size"
		? {min: STROKE_WIDTH_MIN, max: STROKE_WIDTH_MAX, step: STROKE_WIDTH_STEP}
		: {min: STROKE_OPACITY_MIN, max: STROKE_OPACITY_MAX, step: STROKE_OPACITY_STEP};
}

function normalizeBrushSliderValue(setting: BrushSliderSetting, value: number): number {
	return setting === "size" ? normalizeStrokeWidth(value) : normalizeStrokeOpacity(value);
}

function formatBrushSliderThumbPosition(setting: BrushSliderSetting, value: number): string {
	const bounds = getBrushSliderBounds(setting);
	const normalizedValue = normalizeBrushSliderValue(setting, value);
	const ratio = (normalizedValue - bounds.min) / (bounds.max - bounds.min);
	return `${(1 - ratio) * 100}%`;
}

function getBrushSliderValueFromPointer(setting: BrushSliderSetting, sliderEl: HTMLElement, clientY: number): number {
	const bounds = getBrushSliderBounds(setting);
	const rect = sliderEl.getBoundingClientRect();
	const ratio = Math.min(1, Math.max(0, (rect.bottom - clientY) / rect.height));
	return normalizeBrushSliderValue(setting, bounds.min + ratio * (bounds.max - bounds.min));
}

function getBrushSliderKeyboardValue(setting: BrushSliderSetting, event: KeyboardEvent, currentValue: number): number | null {
	const bounds = getBrushSliderBounds(setting);
	const largeStep = bounds.step * 5;

	switch (event.key) {
		case "ArrowUp":
		case "ArrowRight":
			return normalizeBrushSliderValue(setting, Math.min(bounds.max, currentValue + bounds.step));

		case "ArrowDown":
		case "ArrowLeft":
			return normalizeBrushSliderValue(setting, Math.max(bounds.min, currentValue - bounds.step));

		case "PageUp":
			return normalizeBrushSliderValue(setting, Math.min(bounds.max, currentValue + largeStep));

		case "PageDown":
			return normalizeBrushSliderValue(setting, Math.max(bounds.min, currentValue - largeStep));

		case "Home":
			return bounds.min;

		case "End":
			return bounds.max;

		default:
			return null;
	}
}

function createBrushSliderControlEl(
	setting: BrushSliderSetting,
	label: string,
	valueClassName: string,
	valueText: string,
): HTMLElement {
	const sliderEl = activeDocument.createElement("div");
	const labelId = createStrokeId();

	sliderEl.classList.add("draw-in-canvas-brush-slider-control", "draw-in-canvas-brush-slider");
	sliderEl.dataset.brushSlider = setting;
	sliderEl.tabIndex = 0;
	sliderEl.setAttribute("role", "slider");
	sliderEl.setAttribute("aria-labelledby", labelId);
	sliderEl.setAttribute("aria-orientation", "vertical");

	const labelEl = activeDocument.createElement("span");
	labelEl.id = labelId;
	labelEl.classList.add("draw-in-canvas-brush-slider-label");
	labelEl.textContent = label;

	const trackEl = activeDocument.createElement("span");
	trackEl.classList.add("draw-in-canvas-brush-slider-track");

	const thumbEl = activeDocument.createElement("span");
	thumbEl.classList.add("draw-in-canvas-brush-slider-thumb");
	trackEl.appendChild(thumbEl);

	const valueEl = activeDocument.createElement("output");
	valueEl.classList.add("draw-in-canvas-brush-slider-value", valueClassName);
	valueEl.setAttribute("aria-live", "polite");
	valueEl.textContent = valueText;

	sliderEl.append(labelEl, trackEl, valueEl);
	return sliderEl;
}

function createSliderControlEl(
	inputId: string,
	label: string,
	valueClassName: string,
	valueText: string,
	sliderEl: HTMLInputElement,
): HTMLElement {
	const controlEl = activeDocument.createElement("div");
	controlEl.classList.add("draw-in-canvas-stroke-slider-control");

	const labelEl = activeDocument.createElement("label");
	labelEl.htmlFor = inputId;
	labelEl.classList.add("draw-in-canvas-stroke-width-label");
	labelEl.textContent = label;

	const valueEl = activeDocument.createElement("output");
	valueEl.classList.add(valueClassName);
	valueEl.setAttribute("for", inputId);
	valueEl.setAttribute("aria-live", "polite");
	valueEl.textContent = valueText;

	controlEl.append(labelEl, sliderEl, valueEl);
	return controlEl;
}

function trySetPointerCapture(element: Element, pointerId: number): void {
	try {
		element.setPointerCapture(pointerId);
	} catch (error) {
		if (error instanceof DOMException && error.name === "NotFoundError") {
			return;
		}

		throw error;
	}
}

function getZoomControlGroup(controlsEl: HTMLElement): Element | null {
	return Array.from(controlsEl.children).find((child) => child.classList.contains("canvas-control-group"))?.nextElementSibling ?? null;
}

function findCanvasControlButton(controlsEl: HTMLElement, label: string): HTMLElement | null {
	return Array.from(controlsEl.querySelectorAll<HTMLElement>(".canvas-control-item"))
		.find((buttonEl) => buttonEl.getAttribute("aria-label")?.startsWith(label)) ?? null;
}


function isActivationKey(event: KeyboardEvent): boolean {
	return event.key === "Enter" || event.key === " ";
}

function getColorPaletteTab(value: string | undefined): ColorPaletteTab | null {
	return COLOR_PALETTE_TABS.some((tab) => tab.id === value) ? value as ColorPaletteTab : null;
}

function getColorPaletteTabFromKey(currentTab: ColorPaletteTab, event: KeyboardEvent): ColorPaletteTab | null {
	const currentIndex = COLOR_PALETTE_TABS.findIndex((tab) => tab.id === currentTab);

	if (currentIndex === -1) {
		return null;
	}

	switch (event.key) {
		case "ArrowRight":
		case "ArrowDown":
			return COLOR_PALETTE_TABS[(currentIndex + 1) % COLOR_PALETTE_TABS.length]?.id ?? currentTab;

		case "ArrowLeft":
		case "ArrowUp":
			return COLOR_PALETTE_TABS[(currentIndex - 1 + COLOR_PALETTE_TABS.length) % COLOR_PALETTE_TABS.length]?.id ?? currentTab;

		case "Home":
			return COLOR_PALETTE_TABS[0]?.id ?? currentTab;

		case "End":
			return COLOR_PALETTE_TABS[COLOR_PALETTE_TABS.length - 1]?.id ?? currentTab;

		default:
			return null;
	}
}

function getColorWheelControl(value: string | undefined): ColorWheelControl | null {
	return value === "hue" || value === "disc" ? value : null;
}

function getColorValueMode(value: string | undefined): ColorValueMode | null {
	return COLOR_VALUE_MODES.some((mode) => mode.id === value) ? value as ColorValueMode : null;
}

function getColorValueModeConfig(mode: ColorValueMode): {placeholder: string; ariaLabel: string; maxLength: number} {
	switch (mode) {
		case "hsl":
			return {placeholder: "0, 0%, 0%", ariaLabel: "Current hsl stroke color. Click to copy; double-click or press enter to edit.", maxLength: 32};

		case "rgb":
			return {placeholder: "0, 0, 0", ariaLabel: "Current rgb stroke color. Click to copy; double-click or press enter to edit.", maxLength: 32};

		case "lab":
			return {placeholder: "50% 0 0", ariaLabel: "Current Lab stroke color. Click to copy; double-click or press enter to edit.", maxLength: 36};

		default:
			return {placeholder: "", ariaLabel: "Current stroke color value. Click to copy; double-click or press enter to edit.", maxLength: 36};
	}
}

function getColorValueSliderConfigs(mode: ColorValueMode): readonly ColorValueSliderConfig[] {
	switch (mode) {
		case "hsl":
			return HSL_SLIDER_SETTINGS;

		case "rgb":
			return RGB_SLIDER_SETTINGS;

		case "lab":
			return LAB_SLIDER_SETTINGS;

		default:
			return HSL_SLIDER_SETTINGS;
	}
}

function getColorValueSliderConfig(mode: ColorValueMode, value: string | undefined): ColorValueSliderConfig | null {
	return getColorValueSliderConfigs(mode).find((slider) => slider.id === value) ?? null;
}

function getColorValueSliderValue(mode: ColorValueMode, setting: string, hexColor: string, fallbackHue = 0): number {
	switch (mode) {
		case "hsl": {
			const hslSetting = getHslSliderSetting(setting);
			return hslSetting ? getHslSliderValue(hslSetting, getColorWheelHsl(hexColor, fallbackHue)) : HSL_PERCENT_MIN;
		}

		case "rgb": {
			const color = getColorValueRgb(hexColor);

			switch (setting) {
				case "red":
					return normalizeRgbChannel(color.r);

				case "green":
					return normalizeRgbChannel(color.g);

				case "blue":
					return normalizeRgbChannel(color.b);

				default:
					return RGB_CHANNEL_MIN;
			}
		}

		case "lab": {
			const color = getColorValueLab(hexColor);

			switch (setting) {
				case "labLightness":
					return normalizeLabLightness(color.l);

				case "labA":
					return normalizeLabAxis(color.a);

				case "labB":
					return normalizeLabAxis(color.b);

				default:
					return LAB_LIGHTNESS_MIN;
			}
		}

		default:
			return HSL_PERCENT_MIN;
	}
}

function getColorValueWithSliderValue(mode: ColorValueMode, setting: string, value: number, hexColor: string, fallbackHue = 0): ParsedColorValue | null {
	switch (mode) {
		case "hsl": {
			const hslSetting = getHslSliderSetting(setting);

			if (!hslSetting) {
				return null;
			}

			const color = getHslColorWithSliderValue(getColorWheelHsl(hexColor, fallbackHue), hslSetting, value);
			return {hexColor: hslToHex(color), fallbackHue: color.h, hslColor: color};
		}

		case "rgb": {
			const color = getColorValueRgb(hexColor);

			switch (setting) {
				case "red":
					return {hexColor: rgbToHex({...color, r: normalizeRgbChannel(value)})};

				case "green":
					return {hexColor: rgbToHex({...color, g: normalizeRgbChannel(value)})};

				case "blue":
					return {hexColor: rgbToHex({...color, b: normalizeRgbChannel(value)})};

				default:
					return null;
			}
		}

		case "lab": {
			const color = getLabColorWithSliderValue(getColorValueLab(hexColor), setting, value);

			return color ? {hexColor: labToHex(color), labColor: color} : null;
		}

		default:
			return null;
	}
}

function getColorValueSliderCssProps(mode: ColorValueMode, setting: string, hexColor: string, fallbackHue = 0): Record<string, string> {
	return {
		"--draw-in-canvas-hsl-slider-gradient": getColorValueSliderGradient(mode, setting, hexColor, fallbackHue),
		"--draw-in-canvas-hsl-slider-thumb-color": normalizeHexColor(hexColor) ?? DEFAULT_CUSTOM_COLOR,
	};
}

function getHslSliderCssProps(setting: string, color: HslColor): Record<string, string> {
	const hslSetting = getHslSliderSetting(setting);

	return {
		"--draw-in-canvas-hsl-slider-gradient": hslSetting ? getHslSliderGradient(hslSetting, color) : "var(--background-modifier-border)",
		"--draw-in-canvas-hsl-slider-thumb-color": formatHslColor(color),
	};
}

function getLabSliderCssProps(setting: string, color: LabColor): Record<string, string> {
	return {
		"--draw-in-canvas-hsl-slider-gradient": getLabSliderGradient(setting, color),
		"--draw-in-canvas-hsl-slider-thumb-color": labToHex(color),
	};
}

function getColorValueSliderGradient(mode: ColorValueMode, setting: string, hexColor: string, fallbackHue = 0): string {
	switch (mode) {
		case "hsl": {
			const hslSetting = getHslSliderSetting(setting);
			return hslSetting ? getHslSliderGradient(hslSetting, getColorWheelHsl(hexColor, fallbackHue)) : "var(--background-modifier-border)";
		}

		case "rgb":
			return getRgbSliderGradient(setting, getColorValueRgb(hexColor));

		case "lab":
			return getLabSliderGradient(setting, getColorValueLab(hexColor));

		default:
			return "var(--background-modifier-border)";
	}
}

function getRgbSliderGradient(setting: string, color: RgbColor): string {
	const red = normalizeRgbChannel(color.r);
	const green = normalizeRgbChannel(color.g);
	const blue = normalizeRgbChannel(color.b);

	switch (setting) {
		case "red":
			return `linear-gradient(to right, rgb(0, ${green}, ${blue}), rgb(255, ${green}, ${blue}))`;

		case "green":
			return `linear-gradient(to right, rgb(${red}, 0, ${blue}), rgb(${red}, 255, ${blue}))`;

		case "blue":
			return `linear-gradient(to right, rgb(${red}, ${green}, 0), rgb(${red}, ${green}, 255))`;

		default:
			return "var(--background-modifier-border)";
	}
}

function getLabSliderGradient(setting: string, color: LabColor): string {
	switch (setting) {
		case "labLightness":
			return createColorValueGradient(LAB_LIGHTNESS_MIN, LAB_LIGHTNESS_MAX, (value) => labToHex({...color, l: value}));

		case "labA":
			return createColorValueGradient(LAB_AB_MIN, LAB_AB_MAX, (value) => labToHex({...color, a: value}));

		case "labB":
			return createColorValueGradient(LAB_AB_MIN, LAB_AB_MAX, (value) => labToHex({...color, b: value}));

		default:
			return "var(--background-modifier-border)";
	}
}

function createColorValueGradient(min: number, max: number, getColor: (value: number) => string): string {
	const stopCount = 6;
	const stops: string[] = [];

	for (let index = 0; index <= stopCount; index++) {
		const value = min + (max - min) * (index / stopCount);
		stops.push(getColor(value));
	}

	return `linear-gradient(to right, ${stops.join(", ")})`;
}

function formatColorValueInput(mode: ColorValueMode, hexColor: string, fallbackHue = 0): string {
	switch (mode) {
		case "hsl":
			return formatHslColor(getColorWheelHsl(hexColor, fallbackHue));

		case "rgb":
			return formatRgbColor(getColorValueRgb(hexColor));

		case "lab":
			return formatLabColor(getColorValueLab(hexColor));

		default:
			return formatHexColor(hexColor);
	}
}

function parseColorValueInput(mode: ColorValueMode, value: string): ParsedColorValue | null {
	switch (mode) {
		case "hsl": {
			const color = parseHslColor(value);
			return color ? {hexColor: hslToHex(color), fallbackHue: color.h, hslColor: color} : null;
		}

		case "rgb": {
			const color = parseRgbColor(value);
			return color ? {hexColor: rgbToHex(color)} : null;
		}

		case "lab": {
			const color = parseLabColor(value);
			return color ? {hexColor: labToHex(color), labColor: color} : null;
		}

		default:
			return null;
	}
}

function formatColorValueSliderValue(mode: ColorValueMode, setting: string, value: number): string {
	switch (mode) {
		case "hsl": {
			const hslSetting = getHslSliderSetting(setting);
			return hslSetting ? formatHslSliderValue(hslSetting, value) : Math.round(value).toString();
		}

		case "rgb":
			return normalizeRgbChannel(value).toString();

		case "lab":
			return setting === "labLightness" ? `${normalizeLabLightness(value)}%` : normalizeLabAxis(value).toString();

		default:
			return Math.round(value).toString();
	}
}

function getColorValueSliderAriaValue(mode: ColorValueMode, setting: string, value: number): string {
	return `${getColorValueSliderLabel(mode, setting)} ${formatColorValueSliderValue(mode, setting, value)}`;
}

function getColorValueSliderLabel(mode: ColorValueMode, setting: string): string {
	const slider = getColorValueSliderConfig(mode, setting);
	return slider?.label ?? "Color";
}

function getColorValueRgb(hexColor: string): RgbColor {
	return hexToRgb(hexColor) ?? hexToRgb(DEFAULT_CUSTOM_COLOR) ?? {r: 0, g: 0, b: 0};
}

function getColorValueLab(hexColor: string): LabColor {
	return hexToLab(hexColor) ?? hexToLab(DEFAULT_CUSTOM_COLOR) ?? {l: 0, a: 0, b: 0};
}

function getLabSliderValue(setting: string, color: LabColor): number {
	switch (setting) {
		case "labLightness":
			return normalizeLabLightness(color.l);

		case "labA":
			return normalizeLabAxis(color.a);

		case "labB":
			return normalizeLabAxis(color.b);

		default:
			return LAB_LIGHTNESS_MIN;
	}
}

function getLabColorWithSliderValue(color: LabColor, setting: string, value: number): LabColor | null {
	const normalizedColor = normalizeLabColor(color);

	switch (setting) {
		case "labLightness":
			return {...normalizedColor, l: normalizeLabLightness(value)};

		case "labA":
			return {...normalizedColor, a: normalizeLabAxis(value)};

		case "labB":
			return {...normalizedColor, b: normalizeLabAxis(value)};

		default:
			return null;
	}
}

function getHslSliderSetting(value: string | undefined): HslSliderSetting | null {
	return HSL_SLIDER_SETTINGS.some((slider) => slider.id === value) ? value as HslSliderSetting : null;
}

function getHslSliderValue(setting: HslSliderSetting, color: HslColor): number {
	switch (setting) {
		case "hue": {
			const hue = Math.round(normalizeHue(color.h));
			return Math.min(HSL_HUE_MAX, hue);
		}

		case "saturation":
			return Math.round(clampUnit(color.s) * 100);

		case "lightness":
			return Math.round(clampUnit(color.l) * 100);

		default:
			return HSL_PERCENT_MIN;
	}
}

function getHslColorWithSliderValue(color: HslColor, setting: HslSliderSetting, value: number): HslColor {
	const normalizedValue = normalizeHslSliderValue(setting, value);

	switch (setting) {
		case "hue":
			return {...color, h: normalizedValue};

		case "saturation":
			return {...color, s: normalizedValue / 100};

		case "lightness":
			return {...color, l: normalizedValue / 100};

		default:
			return color;
	}
}

function normalizeHslSliderValue(setting: HslSliderSetting, value: number): number {
	const numericValue = Number.isFinite(value) ? value : HSL_PERCENT_MIN;
	const min = setting === "hue" ? HSL_HUE_MIN : HSL_PERCENT_MIN;
	const max = setting === "hue" ? HSL_HUE_MAX : HSL_PERCENT_MAX;
	const steppedValue = Math.round(numericValue / HSL_SLIDER_STEP) * HSL_SLIDER_STEP;

	return Math.min(max, Math.max(min, steppedValue));
}

function getHslSliderGradient(setting: HslSliderSetting, color: HslColor): string {
	const hue = getHslSliderValue("hue", color);
	const saturation = getHslSliderValue("saturation", color);
	const lightness = getHslSliderValue("lightness", color);

	switch (setting) {
		case "hue":
			return "linear-gradient(to right, hsl(0, 100%, 50%), hsl(60, 100%, 50%), hsl(120, 100%, 50%), hsl(180, 100%, 50%), hsl(240, 100%, 50%), hsl(300, 100%, 50%), hsl(360, 100%, 50%))";

		case "saturation":
			return `linear-gradient(to right, hsl(${hue}, 0%, ${lightness}%), hsl(${hue}, 100%, ${lightness}%))`;

		case "lightness":
			return `linear-gradient(to right, hsl(${hue}, ${saturation}%, 0%), hsl(${hue}, ${saturation}%, 50%), hsl(${hue}, ${saturation}%, 100%))`;

		default:
			return "var(--background-modifier-border)";
	}
}

function formatHslSliderValue(setting: HslSliderSetting, value: number): string {
	const normalizedValue = normalizeHslSliderValue(setting, value);
	return setting === "hue" ? `${normalizedValue}°` : `${normalizedValue}%`;
}

function getColorWheelHueFromPointer(element: HTMLElement, clientX: number, clientY: number): number {
	const rect = element.getBoundingClientRect();
	const x = clientX - (rect.left + rect.width / 2);
	const y = clientY - (rect.top + rect.height / 2);
	return normalizeHue(Math.atan2(y, x) * 180 / Math.PI);
}

function getColorWheelDiscValuesFromPointer(element: HTMLElement, clientX: number, clientY: number): Pick<HsvColor, "s" | "v"> {
	const rect = element.getBoundingClientRect();
	const point = constrainColorWheelDiscPoint({
		x: clampUnit((clientX - rect.left) / rect.width),
		y: clampUnit((clientY - rect.top) / rect.height),
	}, getColorWheelDiscThumbRadiusRatio(element));

	return {
		s: point.x,
		v: 1 - point.y,
	};
}

function getColorWheelDiscThumbPosition(color: HsvColor, element: HTMLElement | null): {x: number; y: number} {
	const point = constrainColorWheelDiscPoint({
		x: color.s,
		y: 1 - color.v,
	}, getColorWheelDiscThumbRadiusRatio(element));

	return {
		x: point.x * 100,
		y: point.y * 100,
	};
}

function constrainColorWheelDiscPoint(point: {x: number; y: number}, thumbRadiusRatio: number): {x: number; y: number} {
	const maxDistance = Math.max(0, 0.5 - thumbRadiusRatio);
	const dx = point.x - 0.5;
	const dy = point.y - 0.5;
	const distance = Math.hypot(dx, dy);

	if (distance <= maxDistance || distance === 0) {
		return point;
	}

	const scale = maxDistance / distance;
	return {
		x: 0.5 + dx * scale,
		y: 0.5 + dy * scale,
	};
}

function getColorWheelDiscThumbRadiusRatio(element: HTMLElement | null): number {
	const rect = element?.getBoundingClientRect();
	const diameter = Math.min(rect?.width ?? 0, rect?.height ?? 0);

	if (diameter <= 0) {
		return 0;
	}

	return Math.min(0.5, COLOR_WHEEL_DISC_THUMB_SIZE_PX / 2 / diameter);
}

function getColorWheelHueKeyboardColor(color: HsvColor, event: KeyboardEvent): HsvColor | null {
	const step = event.shiftKey ? COLOR_WHEEL_HUE_KEYBOARD_LARGE_STEP : COLOR_WHEEL_HUE_KEYBOARD_STEP;

	switch (event.key) {
		case "ArrowRight":
		case "ArrowUp":
			return {...color, h: normalizeHue(color.h + step)};

		case "ArrowLeft":
		case "ArrowDown":
			return {...color, h: normalizeHue(color.h - step)};

		case "PageUp":
			return {...color, h: normalizeHue(color.h + COLOR_WHEEL_HUE_KEYBOARD_LARGE_STEP)};

		case "PageDown":
			return {...color, h: normalizeHue(color.h - COLOR_WHEEL_HUE_KEYBOARD_LARGE_STEP)};

		case "Home":
			return {...color, h: 0};

		case "End":
			return {...color, h: 359};

		default:
			return null;
	}
}

function getColorWheelDiscKeyboardColor(color: HsvColor, event: KeyboardEvent): HsvColor | null {
	const step = event.shiftKey ? COLOR_WHEEL_KEYBOARD_LARGE_STEP : COLOR_WHEEL_KEYBOARD_STEP;

	switch (event.key) {
		case "ArrowRight":
			return {...color, s: clampUnit(color.s + step)};

		case "ArrowLeft":
			return {...color, s: clampUnit(color.s - step)};

		case "ArrowUp":
			return {...color, v: clampUnit(color.v + step)};

		case "ArrowDown":
			return {...color, v: clampUnit(color.v - step)};

		case "PageUp":
			return {...color, v: clampUnit(color.v + COLOR_WHEEL_KEYBOARD_LARGE_STEP)};

		case "PageDown":
			return {...color, v: clampUnit(color.v - COLOR_WHEEL_KEYBOARD_LARGE_STEP)};

		case "Home":
			return {...color, s: 0};

		case "End":
			return {...color, s: 1};

		default:
			return null;
	}
}

function getColorWheelHuePosition(hue: number): {x: number; y: number} {
	const angle = normalizeHue(hue) * Math.PI / 180;
	return {
		x: 50 + Math.cos(angle) * COLOR_WHEEL_HUE_RING_RADIUS_PERCENT,
		y: 50 + Math.sin(angle) * COLOR_WHEEL_HUE_RING_RADIUS_PERCENT,
	};
}

function getColorWheelHsv(hexColor: string, fallbackHue = 0): HsvColor {
	const hsv = hexToHsv(hexColor);

	if (!hsv) {
		return {h: normalizeHue(fallbackHue), s: 0, v: 0};
	}

	return {
		...hsv,
		h: hsv.s === 0 ? normalizeHue(fallbackHue) : hsv.h,
	};
}

function normalizeHsvColor(color: HsvColor): HsvColor {
	return {
		h: normalizeHue(color.h),
		s: clampUnit(color.s),
		v: clampUnit(color.v),
	};
}

function getColorWheelHsl(hexColor: string, fallbackHue = 0): HslColor {
	const hsl = hexToHsl(hexColor);

	if (!hsl) {
		return {h: normalizeHue(fallbackHue), s: 0, l: 0};
	}

	return {
		...hsl,
		h: hsl.s === 0 ? normalizeHue(fallbackHue) : hsl.h,
	};
}

function normalizeHslColor(color: HslColor): HslColor {
	return {
		h: normalizeHue(color.h),
		s: clampUnit(color.s),
		l: clampUnit(color.l),
	};
}

function colorsMatch(a: string, b: string): boolean {
	const aHex = normalizeHexColor(a);
	const bHex = normalizeHexColor(b);

	if (aHex && bHex) {
		return aHex === bHex;
	}

	return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function normalizeHexColor(value: string): string | null {
	const match = /^#?([\da-f]{6})$/i.exec(value.trim());
	const hexValue = match?.[1];

	if (!hexValue) {
		return null;
	}

	return `#${hexValue.toLowerCase()}`;
}

function formatHexColor(value: string): string {
	return (normalizeHexColor(value) ?? DEFAULT_CUSTOM_COLOR).toUpperCase();
}

function formatHslColor(color: HslColor): string {
	const hue = getHslSliderValue("hue", color);
	const saturation = getHslSliderValue("saturation", color);
	const lightness = getHslSliderValue("lightness", color);

	return `hsl(${hue}, ${saturation}%, ${lightness}%)`;
}

function formatRgbColor(color: RgbColor): string {
	return `rgb(${normalizeRgbChannel(color.r)}, ${normalizeRgbChannel(color.g)}, ${normalizeRgbChannel(color.b)})`;
}

function formatLabColor(color: LabColor): string {
	return `lab(${normalizeLabLightness(color.l)}% ${normalizeLabAxis(color.a)} ${normalizeLabAxis(color.b)})`;
}

function parseHslColor(value: string): HslColor | null {
	const trimmedValue = value.trim();

	if (!trimmedValue) {
		return null;
	}

	const hslMatch = /^hsla?\(\s*(.*?)\s*\)$/i.exec(trimmedValue);
	const rawBody = hslMatch?.[1] ?? trimmedValue;
	const body = rawBody.replace(/\s*\/\s*[-+]?(?:\d+\.?\d*|\.\d+)%?\s*$/, "").trim();
	const parts = body.includes(",")
		? body.split(",").map((part) => part.trim()).filter((part) => part.length > 0)
		: body.split(/\s+/).map((part) => part.trim()).filter((part) => part.length > 0);

	if (parts.length !== 3 && parts.length !== 4) {
		return null;
	}

	const [huePart, saturationPart, lightnessPart] = parts;

	if (huePart === undefined || saturationPart === undefined || lightnessPart === undefined) {
		return null;
	}

	const hue = parseHslHueValue(huePart);
	const saturation = parseHslPercentageValue(saturationPart);
	const lightness = parseHslPercentageValue(lightnessPart);

	if (hue === null || saturation === null || lightness === null) {
		return null;
	}

	return {
		h: normalizeHue(hue),
		s: saturation / 100,
		l: lightness / 100,
	};
}

function parseRgbColor(value: string): RgbColor | null {
	const parts = getColorInputParts(value, /^rgba?\(\s*(.*?)\s*\)$/i);

	if (!parts) {
		return null;
	}

	const [redPart, greenPart, bluePart] = parts;

	if (redPart === undefined || greenPart === undefined || bluePart === undefined) {
		return null;
	}

	const red = parseRgbChannelValue(redPart);
	const green = parseRgbChannelValue(greenPart);
	const blue = parseRgbChannelValue(bluePart);

	if (red === null || green === null || blue === null) {
		return null;
	}

	return {r: red, g: green, b: blue};
}

function parseLabColor(value: string): LabColor | null {
	const parts = getColorInputParts(value, /^lab\(\s*(.*?)\s*\)$/i);

	if (!parts) {
		return null;
	}

	const [lightnessPart, aPart, bPart] = parts;

	if (lightnessPart === undefined || aPart === undefined || bPart === undefined) {
		return null;
	}

	const lightness = parseLabLightnessValue(lightnessPart);
	const a = parseLabAxisValue(aPart);
	const b = parseLabAxisValue(bPart);

	if (lightness === null || a === null || b === null) {
		return null;
	}

	return {l: lightness, a, b};
}

function getColorInputParts(value: string, functionPattern: RegExp): string[] | null {
	const trimmedValue = value.trim();

	if (!trimmedValue) {
		return null;
	}

	const functionMatch = functionPattern.exec(trimmedValue);

	if (/^[a-z]+\(/i.test(trimmedValue) && !functionMatch) {
		return null;
	}

	const rawBody = functionMatch?.[1] ?? trimmedValue;
	const body = rawBody.replace(/\s*\/\s*[-+]?(?:\d+\.?\d*|\.\d+)%?\s*$/, "").trim();
	const parts = body.includes(",")
		? body.split(",").map((part) => part.trim()).filter((part) => part.length > 0)
		: body.split(/\s+/).map((part) => part.trim()).filter((part) => part.length > 0);

	return parts.length === 3 || parts.length === 4 ? parts : null;
}

function parseRgbChannelValue(value: string): number | null {
	const match = /^([-+]?(?:\d+\.?\d*|\.\d+))(%?)$/.exec(value.trim());
	const numericText = match?.[1];

	if (numericText === undefined) {
		return null;
	}

	const numericValue = Number(numericText);

	if (!Number.isFinite(numericValue)) {
		return null;
	}

	const channelValue = match?.[2] === "%" ? numericValue / 100 * RGB_CHANNEL_MAX : numericValue;

	if (channelValue < RGB_CHANNEL_MIN || channelValue > RGB_CHANNEL_MAX) {
		return null;
	}

	return normalizeRgbChannel(channelValue);
}

function parseLabLightnessValue(value: string): number | null {
	const match = /^([-+]?(?:\d+\.?\d*|\.\d+))%?$/.exec(value.trim());
	const numericText = match?.[1];

	if (numericText === undefined) {
		return null;
	}

	const numericValue = Number(numericText);

	if (!Number.isFinite(numericValue) || numericValue < LAB_LIGHTNESS_MIN || numericValue > LAB_LIGHTNESS_MAX) {
		return null;
	}

	return normalizeLabLightness(numericValue);
}

function parseLabAxisValue(value: string): number | null {
	const match = /^([-+]?(?:\d+\.?\d*|\.\d+))$/.exec(value.trim());
	const numericText = match?.[1];

	if (numericText === undefined) {
		return null;
	}

	const numericValue = Number(numericText);

	if (!Number.isFinite(numericValue) || numericValue < LAB_AB_MIN || numericValue > LAB_AB_MAX) {
		return null;
	}

	return normalizeLabAxis(numericValue);
}

function parseHslHueValue(value: string): number | null {
	const match = /^([-+]?(?:\d+\.?\d*|\.\d+))(deg|°|rad|turn|grad)?$/i.exec(value.trim());
	const numericText = match?.[1];

	if (numericText === undefined) {
		return null;
	}

	const numericValue = Number(numericText);

	if (!Number.isFinite(numericValue)) {
		return null;
	}

	const unit = match?.[2]?.toLowerCase() ?? "deg";

	switch (unit) {
		case "turn":
			return numericValue * 360;

		case "rad":
			return numericValue * 180 / Math.PI;

		case "grad":
			return numericValue * 0.9;

		case "deg":
		case "°":
			return numericValue;

		default:
			return null;
	}
}

function parseHslPercentageValue(value: string): number | null {
	const match = /^([-+]?(?:\d+\.?\d*|\.\d+))%?$/.exec(value.trim());
	const numericText = match?.[1];

	if (numericText === undefined) {
		return null;
	}

	const numericValue = Number(numericText);

	if (!Number.isFinite(numericValue) || numericValue < 0 || numericValue > 100) {
		return null;
	}

	return numericValue;
}

function setHslInputValidity(inputEl: HTMLInputElement, isValid: boolean): void {
	setHexInputValidity(inputEl, isValid);
}

function setHexInputValidity(inputEl: HTMLInputElement, isValid: boolean): void {
	inputEl.classList.toggle("is-invalid", !isValid);
	inputEl.setAttribute("aria-invalid", (!isValid).toString());
}

async function copyTextToClipboard(text: string): Promise<void> {
	if (!navigator.clipboard) {
		throw new Error("Clipboard API is unavailable");
	}

	await navigator.clipboard.writeText(text);
}

function isCopyShortcutEvent(event: KeyboardEvent): boolean {
	return (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c";
}

function getDrawingHistoryShortcutAction(event: KeyboardEvent): DrawingHistoryShortcutAction | null {
	if (event.altKey || (!event.ctrlKey && !event.metaKey)) {
		return null;
	}

	const key = event.key.toLowerCase();

	if (key === "z") {
		return event.shiftKey ? "redo" : "undo";
	}

	if (key === "y" && event.ctrlKey && !event.metaKey && !event.shiftKey) {
		return "redo";
	}

	return null;
}

function getCustomColorShades(hexColor: string): Array<{name: string; value: string}> {
	const baseColor = hexToRgb(hexColor) ?? hexToRgb(DEFAULT_CUSTOM_COLOR);

	if (!baseColor) {
		return [];
	}

	return [
		{name: "Lightest shade", value: rgbToHex(mixRgb(baseColor, {r: 255, g: 255, b: 255}, 0.72))},
		{name: "Light shade", value: rgbToHex(mixRgb(baseColor, {r: 255, g: 255, b: 255}, 0.48))},
		{name: "Soft shade", value: rgbToHex(mixRgb(baseColor, {r: 255, g: 255, b: 255}, 0.24))},
		{name: "Base shade", value: rgbToHex(baseColor)},
		{name: "Deep shade", value: rgbToHex(mixRgb(baseColor, {r: 0, g: 0, b: 0}, 0.18))},
		{name: "Darkest shade", value: rgbToHex(mixRgb(baseColor, {r: 0, g: 0, b: 0}, 0.36))},
	];
}

function hexToRgb(hexColor: string): RgbColor | null {
	const hexValue = normalizeHexColor(hexColor)?.slice(1);

	if (!hexValue) {
		return null;
	}

	return {
		r: Number.parseInt(hexValue.slice(0, 2), 16),
		g: Number.parseInt(hexValue.slice(2, 4), 16),
		b: Number.parseInt(hexValue.slice(4, 6), 16),
	};
}

function hexToHsv(hexColor: string): HsvColor | null {
	const rgbColor = hexToRgb(hexColor);
	return rgbColor ? rgbToHsv(rgbColor) : null;
}

function hexToHsl(hexColor: string): HslColor | null {
	const rgbColor = hexToRgb(hexColor);
	return rgbColor ? rgbToHsl(rgbColor) : null;
}

function hexToLab(hexColor: string): LabColor | null {
	const rgbColor = hexToRgb(hexColor);
	return rgbColor ? rgbToLab(rgbColor) : null;
}

function rgbToHsv(color: RgbColor): HsvColor {
	const r = color.r / 255;
	const g = color.g / 255;
	const b = color.b / 255;
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const delta = max - min;
	let hue = 0;

	if (delta > 0) {
		if (max === r) {
			hue = 60 * (((g - b) / delta) % 6);
		} else if (max === g) {
			hue = 60 * ((b - r) / delta + 2);
		} else {
			hue = 60 * ((r - g) / delta + 4);
		}
	}

	return {
		h: normalizeHue(hue),
		s: max === 0 ? 0 : delta / max,
		v: max,
	};
}

function rgbToHsl(color: RgbColor): HslColor {
	const r = color.r / 255;
	const g = color.g / 255;
	const b = color.b / 255;
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const delta = max - min;
	const lightness = (max + min) / 2;
	let hue = 0;

	if (delta > 0) {
		if (max === r) {
			hue = 60 * (((g - b) / delta) % 6);
		} else if (max === g) {
			hue = 60 * ((b - r) / delta + 2);
		} else {
			hue = 60 * ((r - g) / delta + 4);
		}
	}

	return {
		h: normalizeHue(hue),
		s: delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1)),
		l: lightness,
	};
}

function hsvToHex(color: HsvColor): string {
	return rgbToHex(hsvToRgb(color));
}

function hsvToRgb(color: HsvColor): RgbColor {
	const normalizedColor = normalizeHsvColor(color);
	const hue = normalizedColor.h / 60;
	const chroma = normalizedColor.v * normalizedColor.s;
	const x = chroma * (1 - Math.abs(hue % 2 - 1));
	const m = normalizedColor.v - chroma;
	let r = 0;
	let g = 0;
	let b = 0;

	if (hue < 1) {
		r = chroma;
		g = x;
	} else if (hue < 2) {
		r = x;
		g = chroma;
	} else if (hue < 3) {
		g = chroma;
		b = x;
	} else if (hue < 4) {
		g = x;
		b = chroma;
	} else if (hue < 5) {
		r = x;
		b = chroma;
	} else {
		r = chroma;
		b = x;
	}

	return {
		r: (r + m) * 255,
		g: (g + m) * 255,
		b: (b + m) * 255,
	};
}

function hslToHex(color: HslColor): string {
	return rgbToHex(hslToRgb(color));
}

function hslToRgb(color: HslColor): RgbColor {
	const normalizedColor = normalizeHslColor(color);
	const hue = normalizedColor.h / 60;
	const chroma = (1 - Math.abs(2 * normalizedColor.l - 1)) * normalizedColor.s;
	const x = chroma * (1 - Math.abs(hue % 2 - 1));
	const m = normalizedColor.l - chroma / 2;
	let r = 0;
	let g = 0;
	let b = 0;

	if (hue < 1) {
		r = chroma;
		g = x;
	} else if (hue < 2) {
		r = x;
		g = chroma;
	} else if (hue < 3) {
		g = chroma;
		b = x;
	} else if (hue < 4) {
		g = x;
		b = chroma;
	} else if (hue < 5) {
		r = x;
		b = chroma;
	} else {
		r = chroma;
		b = x;
	}

	return {
		r: (r + m) * 255,
		g: (g + m) * 255,
		b: (b + m) * 255,
	};
}

function labToHex(color: LabColor): string {
	return rgbToHex(labToRgb(color));
}

function rgbToLab(color: RgbColor): LabColor {
	const xyz = rgbToXyz(color);
	const x = labPivotXyz(xyz.x / 0.95047);
	const y = labPivotXyz(xyz.y);
	const z = labPivotXyz(xyz.z / 1.08883);

	return {
		l: 116 * y - 16,
		a: 500 * (x - y),
		b: 200 * (y - z),
	};
}

function labToRgb(color: LabColor): RgbColor {
	const normalizedColor = {
		l: Math.min(LAB_LIGHTNESS_MAX, Math.max(LAB_LIGHTNESS_MIN, Number.isFinite(color.l) ? color.l : 0)),
		a: Math.min(LAB_AB_MAX, Math.max(LAB_AB_MIN, Number.isFinite(color.a) ? color.a : 0)),
		b: Math.min(LAB_AB_MAX, Math.max(LAB_AB_MIN, Number.isFinite(color.b) ? color.b : 0)),
	};
	const y = (normalizedColor.l + 16) / 116;
	const x = normalizedColor.a / 500 + y;
	const z = y - normalizedColor.b / 200;
	const xyz = {
		x: 0.95047 * labPivotInverse(x),
		y: labPivotInverse(y),
		z: 1.08883 * labPivotInverse(z),
	};

	return xyzToRgb(xyz);
}

function rgbToXyz(color: RgbColor): {x: number; y: number; z: number} {
	const red = srgbToLinear(clampRgb(color.r) / 255);
	const green = srgbToLinear(clampRgb(color.g) / 255);
	const blue = srgbToLinear(clampRgb(color.b) / 255);

	return {
		x: red * 0.4124564 + green * 0.3575761 + blue * 0.1804375,
		y: red * 0.2126729 + green * 0.7151522 + blue * 0.072175,
		z: red * 0.0193339 + green * 0.119192 + blue * 0.9503041,
	};
}

function xyzToRgb(color: {x: number; y: number; z: number}): RgbColor {
	const red = color.x * 3.2404542 + color.y * -1.5371385 + color.z * -0.4985314;
	const green = color.x * -0.969266 + color.y * 1.8760108 + color.z * 0.041556;
	const blue = color.x * 0.0556434 + color.y * -0.2040259 + color.z * 1.0572252;

	return {
		r: linearToSrgb(red) * 255,
		g: linearToSrgb(green) * 255,
		b: linearToSrgb(blue) * 255,
	};
}

function srgbToLinear(value: number): number {
	return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(value: number): number {
	const clampedValue = Math.min(1, Math.max(0, value));
	return clampedValue <= 0.0031308 ? clampedValue * 12.92 : 1.055 * (clampedValue ** (1 / 2.4)) - 0.055;
}

function labPivotXyz(value: number): number {
	return value > 216 / 24389 ? Math.cbrt(value) : (841 / 108) * value + 4 / 29;
}

function labPivotInverse(value: number): number {
	const cubedValue = value ** 3;
	return cubedValue > 216 / 24389 ? cubedValue : (108 / 841) * (value - 4 / 29);
}

function mixRgb(from: RgbColor, to: RgbColor, amount: number): RgbColor {
	return {
		r: Math.round(from.r + (to.r - from.r) * amount),
		g: Math.round(from.g + (to.g - from.g) * amount),
		b: Math.round(from.b + (to.b - from.b) * amount),
	};
}

function rgbToHex(color: RgbColor): string {
	return `#${[color.r, color.g, color.b].map((value) => clampRgb(value).toString(16).padStart(2, "0")).join("")}`;
}

function clampRgb(value: number): number {
	return Math.min(255, Math.max(0, Math.round(value)));
}

function normalizeRgbChannel(value: number): number {
	const numericValue = Number.isFinite(value) ? value : RGB_CHANNEL_MIN;
	const steppedValue = Math.round(numericValue / RGB_CHANNEL_STEP) * RGB_CHANNEL_STEP;

	return Math.min(RGB_CHANNEL_MAX, Math.max(RGB_CHANNEL_MIN, steppedValue));
}

function normalizeLabLightness(value: number): number {
	const numericValue = Number.isFinite(value) ? value : LAB_LIGHTNESS_MIN;
	const steppedValue = Math.round(numericValue / LAB_SLIDER_STEP) * LAB_SLIDER_STEP;

	return Math.min(LAB_LIGHTNESS_MAX, Math.max(LAB_LIGHTNESS_MIN, steppedValue));
}

function normalizeLabAxis(value: number): number {
	const numericValue = Number.isFinite(value) ? value : 0;
	const steppedValue = Math.round(numericValue / LAB_SLIDER_STEP) * LAB_SLIDER_STEP;

	return Math.min(LAB_AB_MAX, Math.max(LAB_AB_MIN, steppedValue));
}

function normalizeLabColor(color: LabColor): LabColor {
	return {
		l: normalizeLabLightness(color.l),
		a: normalizeLabAxis(color.a),
		b: normalizeLabAxis(color.b),
	};
}

function clampUnit(value: number): number {
	return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
}

function normalizeHue(value: number): number {
	if (!Number.isFinite(value)) {
		return 0;
	}

	return (value % 360 + 360) % 360;
}

function formatStrokeWidth(width: number): string {
	return `${normalizeStrokeWidth(width)} px`;
}

function formatStrokeHardness(hardness: number): string {
	return `${normalizeStrokeHardness(hardness)}%`;
}

function formatStrokeOpacity(opacity: number): string {
	return `${normalizeStrokeOpacity(opacity)}%`;
}

function formatStrokeOpacityRatio(opacity: number): string {
	return (normalizeStrokeOpacity(opacity) / 100).toString();
}

function getStrokeHardnessBlurRadius(stroke: CanvasStroke): number {
	const softness = 1 - normalizeStrokeHardness(stroke.hardness) / 100;

	if (softness <= 0) {
		return 0;
	}

	return roundCoordinate(Math.max(0, stroke.width * softness * 0.35));
}

function createStrokePoint(x: number, y: number, event: PointerEvent): StrokePoint {
	const point: StrokePoint = {
		x: roundCoordinate(x),
		y: roundCoordinate(y),
	};
	const pressure = getPointerPressure(event);

	if (pressure !== undefined) {
		point.pressure = pressure;
	}

	return point;
}

function getPointerPressure(event: PointerEvent): number | undefined {
	if (!shouldCapturePointerPressure(event)) {
		return undefined;
	}

	return normalizeStrokePressure(event.pressure);
}

function shouldCapturePointerPressure(event: PointerEvent): boolean {
	return isPenPointerEvent(event);
}

function isPenPointerEvent(event: PointerEvent): boolean {
	return event.pointerType === "pen";
}

function isPointerEventInsideElement(event: PointerEvent, element: Element): boolean {
	const rect = element.getBoundingClientRect();

	return event.clientX >= rect.left
		&& event.clientX <= rect.right
		&& event.clientY >= rect.top
		&& event.clientY <= rect.bottom;
}

function getSvgScreenScale(matrix: DOMMatrix): number {
	const scale = Math.max(Math.hypot(matrix.a, matrix.b), Math.hypot(matrix.c, matrix.d));
	return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

function getCoalescedPointerEvents(event: PointerEvent): PointerEvent[] {
	const coalescedEvents = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [];
	return coalescedEvents;
}

function getStrokePointSubset(stroke: CanvasStroke, startIndex: number, endIndex: number): CanvasStroke {
	return {
		...stroke,
		points: stroke.points.slice(startIndex, endIndex),
	};
}

function strokeHasPressure(stroke: CanvasStroke): boolean {
	return stroke.points.some((point) => point.pressure !== undefined);
}

function hasSelectionModifier(event: MouseEvent | PointerEvent): boolean {
	return event.shiftKey || event.ctrlKey || event.metaKey;
}

function isSpaceKeyEvent(event: KeyboardEvent): boolean {
	return event.code === "Space" || event.key === " ";
}

function isSelectToolShortcutEvent(event: KeyboardEvent): boolean {
	return event.key === "1" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

function isEditableEventTarget(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) {
		return false;
	}

	return target.isContentEditable
		|| target.instanceOf(HTMLInputElement)
		|| target.instanceOf(HTMLTextAreaElement)
		|| target.instanceOf(HTMLSelectElement);
}

function isNativeCanvasContentTarget(target: EventTarget | null): boolean {
	if (!(target instanceof Element)) {
		return false;
	}

	return Boolean(target.closest(
		".canvas-node, .canvas-edge, .canvas-card-menu, .canvas-menu, .canvas-menu-container, .canvas-controls, .canvas-control-group, .canvas-control-item",
	));
}

function isCanvasControlTarget(target: EventTarget | null): boolean {
	if (!(target instanceof Element)) {
		return false;
	}

	return Boolean(target.closest(
		".canvas-menu, .canvas-menu-container, .canvas-controls, .canvas-control-group, .canvas-control-item, .draw-in-canvas-brush-controls, .draw-in-canvas-color-palette, .draw-in-canvas-stroke-settings-palette",
	));
}

function isPresent<T>(value: T | null): value is T {
	return value !== null;
}
function distanceBetween(a: StrokePoint, b: StrokePoint): number {
	return Math.hypot(a.x - b.x, a.y - b.y);
}

function getStrokePolylineLength(points: readonly StrokePoint[]): number {
	let length = 0;

	for (let index = 1; index < points.length; index++) {
		const previousPoint = points[index - 1];
		const point = points[index];

		if (previousPoint && point) {
			length += distanceBetween(previousPoint, point);
		}
	}

	return length;
}

function distanceToPolyline(point: StrokePoint, points: readonly StrokePoint[], stopAtDistance?: number): number {
	const firstPoint = points[0];

	if (!firstPoint) {
		return Number.POSITIVE_INFINITY;
	}

	if (points.length === 1) {
		return distanceBetween(point, firstPoint);
	}

	let shortestDistance = Number.POSITIVE_INFINITY;

	for (let index = 1; index < points.length; index++) {
		const from = points[index - 1];
		const to = points[index];

		if (!from || !to) {
			continue;
		}

		shortestDistance = Math.min(shortestDistance, distanceToSegment(point, from, to));

		if (stopAtDistance !== undefined && shortestDistance <= stopAtDistance) {
			return shortestDistance;
		}
	}

	return shortestDistance;
}

function distanceToSegment(point: StrokePoint, from: StrokePoint, to: StrokePoint): number {
	const segmentX = to.x - from.x;
	const segmentY = to.y - from.y;
	const lengthSquared = segmentX * segmentX + segmentY * segmentY;

	if (lengthSquared === 0) {
		return distanceBetween(point, from);
	}

	const projection = Math.max(0, Math.min(1, ((point.x - from.x) * segmentX + (point.y - from.y) * segmentY) / lengthSquared));
	const closestPoint = {
		x: from.x + projection * segmentX,
		y: from.y + projection * segmentY,
	};

	return distanceBetween(point, closestPoint);
}

function getStrokeBounds(stroke: CanvasStroke): StrokeBounds | null {
	const firstPoint = stroke.points[0];

	if (!firstPoint) {
		return null;
	}

	let minX = firstPoint.x;
	let maxX = firstPoint.x;
	let minY = firstPoint.y;
	let maxY = firstPoint.y;

	for (let index = 1; index < stroke.points.length; index++) {
		const point = stroke.points[index];

		if (!point) {
			continue;
		}

		minX = Math.min(minX, point.x);
		maxX = Math.max(maxX, point.x);
		minY = Math.min(minY, point.y);
		maxY = Math.max(maxY, point.y);
	}

	return {minX, minY, maxX, maxY};
}

function mergeBounds(a: StrokeBounds, b: StrokeBounds): StrokeBounds {
	return {
		minX: Math.min(a.minX, b.minX),
		minY: Math.min(a.minY, b.minY),
		maxX: Math.max(a.maxX, b.maxX),
		maxY: Math.max(a.maxY, b.maxY),
	};
}
function getBoundsFromPoints(a: StrokePoint, b: StrokePoint): StrokeBounds {
	return {
		minX: Math.min(a.x, b.x),
		minY: Math.min(a.y, b.y),
		maxX: Math.max(a.x, b.x),
		maxY: Math.max(a.y, b.y),
	};
}

function doBoundsIntersect(a: StrokeBounds, b: StrokeBounds, padding = 0): boolean {
	return a.minX <= b.maxX + padding
		&& a.maxX >= b.minX - padding
		&& a.minY <= b.maxY + padding
		&& a.maxY >= b.minY - padding;
}

function isPointNearBounds(point: StrokePoint, bounds: StrokeBounds, padding: number): boolean {
	return point.x >= bounds.minX - padding
		&& point.x <= bounds.maxX + padding
		&& point.y >= bounds.minY - padding
		&& point.y <= bounds.maxY + padding;
}

function expandBounds(bounds: StrokeBounds, padding: number): StrokeBounds {
	return {
		minX: bounds.minX - padding,
		minY: bounds.minY - padding,
		maxX: bounds.maxX + padding,
		maxY: bounds.maxY + padding,
	};
}

function getBoundsCenter(bounds: StrokeBounds): StrokePoint {
	return {
		x: (bounds.minX + bounds.maxX) / 2,
		y: (bounds.minY + bounds.maxY) / 2,
	};
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function removeItemInPlace<T>(items: T[], item: T): void {
	const index = items.indexOf(item);

	if (index !== -1) {
		items.splice(index, 1);
	}
}

function getResizeHandlePoint(bounds: StrokeBounds, handle: ResizeHandle): StrokePoint {
	switch (handle) {
		case "nw":
			return {x: bounds.minX, y: bounds.minY};

		case "ne":
			return {x: bounds.maxX, y: bounds.minY};

		case "se":
			return {x: bounds.maxX, y: bounds.maxY};

		case "sw":
			return {x: bounds.minX, y: bounds.maxY};

		default:
			return assertNever(handle);
	}
}

function getOppositeResizeHandle(handle: ResizeHandle): ResizeHandle {
	switch (handle) {
		case "nw":
			return "se";

		case "ne":
			return "sw";

		case "se":
			return "nw";

		case "sw":
			return "ne";

		default:
			return assertNever(handle);
	}
}

function getResizeHandleCursor(handle: ResizeHandle): string {
	switch (handle) {
		case "nw":
		case "se":
			return "nwse-resize";

		case "ne":
		case "sw":
			return "nesw-resize";

		default:
			return assertNever(handle);
	}
}

function translatePointsInPlace(points: StrokePoint[], delta: StrokePoint): void {
	for (const point of points) {
		point.x = roundCoordinate(point.x + delta.x);
		point.y = roundCoordinate(point.y + delta.y);
	}
}

function scalePointsInPlace(points: StrokePoint[], origin: StrokePoint, scale: number): void {
	for (const point of points) {
		point.x = roundCoordinate(origin.x + (point.x - origin.x) * scale);
		point.y = roundCoordinate(origin.y + (point.y - origin.y) * scale);
	}
}

function translateBounds(bounds: StrokeBounds, delta: StrokePoint): StrokeBounds {
	return {
		minX: roundCoordinate(bounds.minX + delta.x),
		minY: roundCoordinate(bounds.minY + delta.y),
		maxX: roundCoordinate(bounds.maxX + delta.x),
		maxY: roundCoordinate(bounds.maxY + delta.y),
	};
}

function scaleBounds(bounds: StrokeBounds, origin: StrokePoint, scale: number): StrokeBounds {
	const topLeft = scalePoint({x: bounds.minX, y: bounds.minY}, origin, scale);
	const topRight = scalePoint({x: bounds.maxX, y: bounds.minY}, origin, scale);
	const bottomRight = scalePoint({x: bounds.maxX, y: bounds.maxY}, origin, scale);
	const bottomLeft = scalePoint({x: bounds.minX, y: bounds.maxY}, origin, scale);

	return {
		minX: Math.min(topLeft.x, topRight.x, bottomRight.x, bottomLeft.x),
		minY: Math.min(topLeft.y, topRight.y, bottomRight.y, bottomLeft.y),
		maxX: Math.max(topLeft.x, topRight.x, bottomRight.x, bottomLeft.x),
		maxY: Math.max(topLeft.y, topRight.y, bottomRight.y, bottomLeft.y),
	};
}

function scalePoint(point: StrokePoint, origin: StrokePoint, scale: number): StrokePoint {
	return {
		x: roundCoordinate(origin.x + (point.x - origin.x) * scale),
		y: roundCoordinate(origin.y + (point.y - origin.y) * scale),
	};
}

function negatePoint(point: StrokePoint): StrokePoint {
	return {x: -point.x, y: -point.y};
}

function translateToTransform(delta: StrokePoint): string {
	return `translate(${delta.x} ${delta.y})`;
}

function scaleToTransform(origin: StrokePoint, scale: number): string {
	const formattedScale = formatScale(scale);
	return `translate(${origin.x} ${origin.y}) scale(${formattedScale}) translate(${-origin.x} ${-origin.y})`;
}

function formatScale(value: number): string {
	return Number(value.toFixed(4)).toString();
}

function clonePoint(point: StrokePoint): StrokePoint {
	const clonedPoint: StrokePoint = {x: point.x, y: point.y};

	if (point.pressure !== undefined) {
		clonedPoint.pressure = point.pressure;
	}

	return clonedPoint;
}

function clonePoints(points: readonly StrokePoint[]): StrokePoint[] {
	return points.map(clonePoint);
}

function cloneStroke(stroke: CanvasStroke): CanvasStroke {
	return {
		...stroke,
		handwriting: {...stroke.handwriting},
		points: clonePoints(stroke.points),
	};
}

function cloneStrokes(strokes: readonly CanvasStroke[]): CanvasStroke[] {
	return strokes.map(cloneStroke);
}

function cloneStrokeColorChange(change: StrokeColorChange): StrokeColorChange {
	return {...change};
}

function cloneStrokeColorChanges(changes: readonly StrokeColorChange[]): StrokeColorChange[] {
	return changes.map(cloneStrokeColorChange);
}

function cloneStrokeStyleChange(change: StrokeStyleChange): StrokeStyleChange {
	return {
		strokeId: change.strokeId,
		previousStyle: cloneStrokeStyle(change.previousStyle),
		nextStyle: cloneStrokeStyle(change.nextStyle),
	};
}

function cloneStrokeStyleChanges(changes: readonly StrokeStyleChange[]): StrokeStyleChange[] {
	return changes.map(cloneStrokeStyleChange);
}

function cloneHistoryAction(action: DrawingHistoryAction): DrawingHistoryAction {
	switch (action.type) {
		case "add-stroke":
			return {type: "add-stroke", stroke: cloneStroke(action.stroke)};

		case "clear-strokes":
			return {type: "clear-strokes", strokes: cloneStrokes(action.strokes)};

		case "delete-strokes":
			return {
				type: "delete-strokes",
				strokes: cloneStrokes(action.strokes),
				indices: [...action.indices],
			};

		case "reorder-strokes":
			return {
				type: "reorder-strokes",
				beforeStrokeIds: [...action.beforeStrokeIds],
				afterStrokeIds: [...action.afterStrokeIds],
				selectedStrokeIds: [...action.selectedStrokeIds],
			};

		case "recolor-strokes":
			return {type: "recolor-strokes", changes: cloneStrokeColorChanges(action.changes)};

		case "restyle-strokes":
			return {type: "restyle-strokes", changes: cloneStrokeStyleChanges(action.changes)};

		case "move-stroke":
			return {
				type: "move-stroke",
				strokeId: action.strokeId,
				delta: clonePoint(action.delta),
			};

		case "move-strokes":
			return {
				type: "move-strokes",
				strokeIds: [...action.strokeIds],
				delta: clonePoint(action.delta),
			};

		case "resize-strokes":
			return {
				type: "resize-strokes",
				strokeIds: [...action.strokeIds],
				origin: clonePoint(action.origin),
				scale: action.scale,
			};

		default:
			return assertNever(action);
	}
}

function isFiniteBounds(bounds: StrokeBounds): boolean {
	return Number.isFinite(bounds.minX)
		&& Number.isFinite(bounds.minY)
		&& Number.isFinite(bounds.maxX)
		&& Number.isFinite(bounds.maxY)
		&& bounds.minX <= bounds.maxX
		&& bounds.minY <= bounds.maxY;
}

function assertNever(value: never): never {
	throw new Error(`Unexpected history action: ${JSON.stringify(value)}`);
}