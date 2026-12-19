export const PEN_ERASER_BUTTONS_MASK = 32;
export const PEN_ERASER_BUTTON = 5;

interface StylusButtonEventLike {
	pointerType: string;
	button: number;
	buttons: number;
}

export function isPenEraserPointerEvent(event: StylusButtonEventLike): boolean {
	return event.pointerType === "pen"
		&& ((event.buttons & PEN_ERASER_BUTTONS_MASK) !== 0 || event.button === PEN_ERASER_BUTTON);
}
