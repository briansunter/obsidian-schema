/**
 * Applies a saved configuration change (e.g. a new schema path) without
 * depending on the settings panel lifecycle. `request()` debounces rapid
 * changes; `flush()` applies a pending change immediately — used when the
 * settings panel closes so a saved path always converges without requiring
 * the panel to stay open. `cancel()` drops the pending change (unload only).
 *
 * Dependency-free so it can be unit-tested without Obsidian mocks.
 */
export class ConfigReloadCoordinator {
	private timer: ReturnType<typeof setTimeout> | null = null;
	private pending = false;

	constructor(
		private readonly apply: () => void,
		private readonly delayMs = 600,
	) {}

	request(): void {
		this.pending = true;
		this.cancelTimer();
		this.timer = setTimeout(() => {
			this.timer = null;
			this.pending = false;
			this.apply();
		}, this.delayMs);
	}

	/** Apply a pending change now. Returns true when work was flushed. */
	flush(): boolean {
		if (!this.pending) return false;
		this.cancelTimer();
		this.pending = false;
		this.apply();
		return true;
	}

	cancel(): void {
		this.cancelTimer();
		this.pending = false;
	}

	hasPending(): boolean {
		return this.pending;
	}

	private cancelTimer(): void {
		if (this.timer !== null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
	}
}
