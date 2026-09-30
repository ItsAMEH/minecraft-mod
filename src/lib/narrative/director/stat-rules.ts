// src/lib/narrative/director/stat-rules.ts
/** Stage 5 assumption: all stat bounds and stored stat values use the named statistic's own unit. */

/** Server-owned range and mutability policy for one statistic. */
export interface StatRule {
	min: number;
	max: number;
	locked: boolean;
	integer?: boolean;
}

/** Lookup surface used to validate model-proposed stat changes. */
export interface StatRuleSet {
	/** @returns The rule for a known stat, or undefined when the stat is unknown. */
	get(stat: string): StatRule | undefined;
}

/** Immutable map-backed stat policy. */
export class MapStatRuleSet implements StatRuleSet {
	readonly #rules: Map<string, StatRule>;

	/**
	 * Creates a stat rule map with copied values.
	 * @param rules Entries keyed by stat identifier.
	 * @throws RangeError for invalid ranges.
	 */
	constructor(rules: Readonly<Record<string, StatRule>>) {
		this.#rules = new Map<string, StatRule>();
		for (const [stat, rule] of Object.entries(rules)) {
			if (!Number.isFinite(rule.min) || !Number.isFinite(rule.max) || rule.min > rule.max) {
				throw new RangeError(`Invalid stat range for ${stat}`);
			}
			this.#rules.set(stat, Object.freeze({ ...rule }));
		}
	}

	/** @returns A defensive copy of the requested stat rule. */
	get(stat: string): StatRule | undefined {
		const rule = this.#rules.get(stat);
		return rule ? { ...rule } : undefined;
	}
}