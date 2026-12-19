export const STROKE_WIDTH_MIN = 1;
export const STROKE_WIDTH_MAX = 32;
export const STROKE_WIDTH_STEP = 1;
export const DEFAULT_STROKE_WIDTH = 4;
export const STROKE_HARDNESS_MIN = 0;
export const STROKE_HARDNESS_MAX = 100;
export const STROKE_HARDNESS_STEP = 1;
export const DEFAULT_STROKE_HARDNESS = 100;
export const STROKE_OPACITY_MIN = 1;
export const STROKE_OPACITY_MAX = 100;
export const STROKE_OPACITY_STEP = 1;
export const DEFAULT_STROKE_OPACITY = 100;
export const FREEHAND_THINNING_MIN = -0.99;
export const FREEHAND_THINNING_MAX = 0.99;
export const FREEHAND_THINNING_STEP = 0.01;
export const DEFAULT_FREEHAND_THINNING = 0.5;
export const FREEHAND_STREAMLINE_MIN = 0.01;
export const FREEHAND_STREAMLINE_MAX = 0.99;
export const FREEHAND_STREAMLINE_STEP = 0.01;
export const DEFAULT_FREEHAND_STREAMLINE = 0.5;
export const FREEHAND_SMOOTHING_MIN = 0.01;
export const FREEHAND_SMOOTHING_MAX = 0.99;
export const FREEHAND_SMOOTHING_STEP = 0.01;
export const DEFAULT_FREEHAND_SMOOTHING = 0.5;
export const FREEHAND_TAPER_MIN = 0;
export const FREEHAND_TAPER_MAX = 100;
export const FREEHAND_TAPER_STEP = 1;
export const DEFAULT_FREEHAND_TAPER_START = 8;
export const DEFAULT_FREEHAND_TAPER_END = 8;

export const FREEHAND_SLIDER_SETTINGS = {
	strokeThinning: {
		label: "Thinning",
		min: FREEHAND_THINNING_MIN,
		max: FREEHAND_THINNING_MAX,
		step: FREEHAND_THINNING_STEP,
		defaultValue: DEFAULT_FREEHAND_THINNING,
		ariaLabel: "Stroke thinning",
	},
	strokeStreamline: {
		label: "Streamline",
		min: FREEHAND_STREAMLINE_MIN,
		max: FREEHAND_STREAMLINE_MAX,
		step: FREEHAND_STREAMLINE_STEP,
		defaultValue: DEFAULT_FREEHAND_STREAMLINE,
		ariaLabel: "Stroke streamline",
	},
	strokeSmoothing: {
		label: "Smoothing",
		min: FREEHAND_SMOOTHING_MIN,
		max: FREEHAND_SMOOTHING_MAX,
		step: FREEHAND_SMOOTHING_STEP,
		defaultValue: DEFAULT_FREEHAND_SMOOTHING,
		ariaLabel: "Stroke smoothing",
	},
	strokeTaperStart: {
		label: "Taper start",
		min: FREEHAND_TAPER_MIN,
		max: FREEHAND_TAPER_MAX,
		step: FREEHAND_TAPER_STEP,
		defaultValue: DEFAULT_FREEHAND_TAPER_START,
		ariaLabel: "Stroke taper start",
	},
	strokeTaperEnd: {
		label: "Taper end",
		min: FREEHAND_TAPER_MIN,
		max: FREEHAND_TAPER_MAX,
		step: FREEHAND_TAPER_STEP,
		defaultValue: DEFAULT_FREEHAND_TAPER_END,
		ariaLabel: "Stroke taper end",
	},
} as const;

export type FreehandSliderSetting = keyof typeof FREEHAND_SLIDER_SETTINGS;

export interface DrawInCanvasSettings {
	strokeColor: string;
	strokeWidth: number;
	strokeHardness: number;
	strokeOpacity: number;
	beautifulStrokes: boolean;
	usePenCursorFallback: boolean;
	palmRejection: boolean;
	allowTinyCanvasElements: boolean;
	strokeThinning: number;
	strokeStreamline: number;
	strokeSmoothing: number;
	strokeTaperStart: number;
	strokeTaperEnd: number;
}

export const DEFAULT_SETTINGS: DrawInCanvasSettings = {
	strokeColor: "#ff5a5f",
	strokeWidth: DEFAULT_STROKE_WIDTH,
	strokeHardness: DEFAULT_STROKE_HARDNESS,
	strokeOpacity: DEFAULT_STROKE_OPACITY,
	beautifulStrokes: false,
	usePenCursorFallback: true,
	palmRejection: true,
	allowTinyCanvasElements: false,
	strokeThinning: DEFAULT_FREEHAND_THINNING,
	strokeStreamline: DEFAULT_FREEHAND_STREAMLINE,
	strokeSmoothing: DEFAULT_FREEHAND_SMOOTHING,
	strokeTaperStart: DEFAULT_FREEHAND_TAPER_START,
	strokeTaperEnd: DEFAULT_FREEHAND_TAPER_END,
};

export function normalizeStrokeWidth(value: unknown): number {
	const numericValue = typeof value === "number" ? value : Number(value);

	if (!Number.isFinite(numericValue)) {
		return DEFAULT_STROKE_WIDTH;
	}

	const steppedValue = Math.round(numericValue / STROKE_WIDTH_STEP) * STROKE_WIDTH_STEP;
	return Math.min(STROKE_WIDTH_MAX, Math.max(STROKE_WIDTH_MIN, steppedValue));
}

export function normalizeStrokeHardness(value: unknown): number {
	const numericValue = typeof value === "number" ? value : Number(value);

	if (!Number.isFinite(numericValue)) {
		return DEFAULT_STROKE_HARDNESS;
	}

	const steppedValue = Math.round(numericValue / STROKE_HARDNESS_STEP) * STROKE_HARDNESS_STEP;
	return Math.min(STROKE_HARDNESS_MAX, Math.max(STROKE_HARDNESS_MIN, steppedValue));
}

export function normalizeStrokeOpacity(value: unknown): number {
	const numericValue = typeof value === "number" ? value : Number(value);

	if (!Number.isFinite(numericValue)) {
		return DEFAULT_STROKE_OPACITY;
	}

	const steppedValue = Math.round(numericValue / STROKE_OPACITY_STEP) * STROKE_OPACITY_STEP;
	return Math.min(STROKE_OPACITY_MAX, Math.max(STROKE_OPACITY_MIN, steppedValue));
}

export function normalizeFreehandSliderValue(setting: FreehandSliderSetting, value: unknown): number {
	const slider = FREEHAND_SLIDER_SETTINGS[setting];
	const numericValue = typeof value === "number" ? value : Number(value);

	if (!Number.isFinite(numericValue)) {
		return slider.defaultValue;
	}

	const steppedValue = Math.round(numericValue / slider.step) * slider.step;
	const clampedValue = Math.min(slider.max, Math.max(slider.min, steppedValue));
	return roundSliderValue(clampedValue, slider.step);
}

export function normalizeDrawInCanvasSettings(
	settings: Partial<DrawInCanvasSettings> | null | undefined,
): DrawInCanvasSettings {
	const savedSettings = settings ?? {};

	return {
		...DEFAULT_SETTINGS,
		...savedSettings,
		strokeColor: savedSettings.strokeColor?.trim() || DEFAULT_SETTINGS.strokeColor,
		strokeWidth: normalizeStrokeWidth(savedSettings.strokeWidth),
		strokeHardness: normalizeStrokeHardness(savedSettings.strokeHardness),
		strokeOpacity: normalizeStrokeOpacity(savedSettings.strokeOpacity),
		beautifulStrokes: savedSettings.beautifulStrokes === true,
		usePenCursorFallback: savedSettings.usePenCursorFallback !== false,
		palmRejection: savedSettings.palmRejection !== false,
		allowTinyCanvasElements: savedSettings.allowTinyCanvasElements === true,
		strokeThinning: normalizeFreehandSliderValue("strokeThinning", savedSettings.strokeThinning),
		strokeStreamline: normalizeFreehandSliderValue("strokeStreamline", savedSettings.strokeStreamline),
		strokeSmoothing: normalizeFreehandSliderValue("strokeSmoothing", savedSettings.strokeSmoothing),
		strokeTaperStart: normalizeFreehandSliderValue("strokeTaperStart", savedSettings.strokeTaperStart),
		strokeTaperEnd: normalizeFreehandSliderValue("strokeTaperEnd", savedSettings.strokeTaperEnd),
	};
}

function roundSliderValue(value: number, step: number): number {
	const decimalPlaces = step.toString().split(".")[1]?.length ?? 0;
	return Number(value.toFixed(decimalPlaces));
}
