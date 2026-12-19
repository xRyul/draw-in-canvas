export class StylusPriorityPalmRejection {
	private hasSeenPen = false;

	observePointerType(pointerType: string): boolean {
		if (pointerType !== "pen" || this.hasSeenPen) {
			return false;
		}

		this.hasSeenPen = true;
		return true;
	}

	shouldAcceptPointerType(pointerType: string): boolean {
		return pointerType !== "touch" || !this.hasSeenPen;
	}

	get penSeen(): boolean {
		return this.hasSeenPen;
	}

	reset(): void {
		this.hasSeenPen = false;
	}
}
