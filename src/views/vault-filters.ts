import type { Component } from "obsidian";
import type { ValidationState } from "../types";
import { filterResults, filterSummary, resultRules, type ResultRow } from "./result-filter";
import { issueCount, resultPaths } from "./results-model";

/** Ephemeral filters belong to the Vault scope and survive a trip to Current note. */
export class VaultFilters {
	private readonly root: HTMLElement;
	private readonly search: HTMLInputElement;
	private readonly rule: HTMLSelectElement;
	private readonly counts: HTMLElement;
	private readonly feedback: HTMLElement;
	private paths: string[] = [];
	private expiredRule?: HTMLOptionElement;

	constructor(view: Component, parent: HTMLElement, onChange: () => void, focusFirst: () => void) {
		this.root = parent.createDiv({ cls: "note-schema-filters" });
		this.search = this.root.createEl("input", {
			type: "search", placeholder: "Find note, field or rule…",
			attr: { "aria-label": "Search note paths, properties, rules and messages" },
		});
		this.rule = this.root.createEl("select", { cls: "dropdown", attr: { "aria-label": "Filter by rule" } });
		this.feedback = this.root.createDiv({ cls: "note-schema-filter-feedback" });
		this.counts = this.feedback.createSpan({ attr: { role: "status" } });
		const clear = this.feedback.createEl("button", { text: "Clear filters" });
		const changeRule = () => {
			if (this.expiredRule && !this.expiredRule.selected) {
				this.expiredRule.remove();
				this.expiredRule = undefined;
			}
			// Hide the selector if only one rule and the "All rules" option remain.
			this.rule.hidden = this.rule.options.length < 3 && !this.rule.value;
			if (this.rule.hidden) this.search.focus();
			onChange();
		};
		const reset = () => {
			this.search.value = "";
			this.rule.value = "";
			this.search.focus();
			changeRule();
		};
		view.registerDomEvent(this.search, "input", onChange);
		view.registerDomEvent(this.rule, "change", changeRule);
		view.registerDomEvent(clear, "click", reset);
		view.registerDomEvent(this.search, "keydown", (event) => {
			if (event.isComposing) return;
			if (event.key === "Enter") {
				event.preventDefault();
				focusFirst();
			} else if (event.key === "Escape" && this.active) {
				event.preventDefault();
				event.stopPropagation();
				reset();
			}
		});
	}

	private get active(): boolean {
		return !!this.search.value.trim() || !!this.rule.value;
	}

	update(state: ValidationState, vault: boolean): void {
		if (!vault || state.configStatus !== "ready") {
			this.root.hidden = true;
			return;
		}
		this.paths = resultPaths(state);
		this.root.hidden = !this.paths.length && !this.active && !this.root.contains(this.root.ownerDocument.activeElement);
		const options = resultRules(state);
		const selected = this.rule.value;
		if (selected && !options.some((option) => option.id === selected)) {
			// Keep the filter explicit if the last issue was fixed during a live update.
			options.push({ id: selected, name: this.rule.selectedOptions[0]?.dataset.name ?? selected, count: 0 });
		}
		this.rule.empty();
		this.expiredRule = undefined;
		this.rule.createEl("option", { text: "All rules" }).value = "";
		const names = new Set<string>();
		const duplicates = new Set<string>();
		for (const { name } of options) {
			if (names.has(name)) duplicates.add(name);
			names.add(name);
		}
		for (const { id, name, count } of options) {
			const label = duplicates.has(name) ? `${name} (${id})` : name;
			const option = this.rule.createEl("option", { text: `${label} · ${issueCount(count)}` });
			if (!count) this.expiredRule = option;
			option.value = id;
			option.dataset.name = name;
		}
		this.rule.value = selected;
		this.rule.hidden = options.length < 2 && !selected;
	}

	results(state: ValidationState): ResultRow[] {
		const rows = filterResults(state, this.paths, this.search.value, this.rule.value);
		this.feedback.hidden = !this.active;
		if (this.active) this.counts.setText(filterSummary(state, rows));
		return rows;
	}
}
