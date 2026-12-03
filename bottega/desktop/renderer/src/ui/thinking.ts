/** Shared labels and capability checks for reasoning effort controls. */

import type { Option } from "@bottega/ui/Select.tsx";

const DEFAULT_LEVELS: BottegaThinking[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const LABELS: Record<BottegaThinking, string> = {
	off: "Off",
	minimal: "Minimal",
	low: "Low",
	medium: "Medium",
	high: "High",
	xhigh: "Extra high",
	max: "Max",
};

export function thinkingOptions(levels?: BottegaThinking[]): Option<BottegaThinking>[] {
	return (levels?.length ? levels : DEFAULT_LEVELS).map((value) => ({
		value,
		label: LABELS[value] ?? value,
	}));
}

/** Whether the chosen model advertises reasoning support; assumes true until the catalog says otherwise. */
export function modelSupportsReasoning(
	shelf: BottegaCatalog | null,
	provider?: string | null,
	model?: string | null,
): boolean {
	if (!shelf || !provider || !model) return true;
	const found = shelf.providers.find((entry) => entry.id === provider)?.models.find((entry) => entry.id === model);
	return found ? found.reasoning : true;
}
