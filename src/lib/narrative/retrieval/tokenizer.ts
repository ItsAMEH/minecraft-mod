// src/lib/narrative/retrieval/tokenizer.ts
/** Stage 2 assumption: GPT token counts use the package's default encoding; the heuristic is only a rough fallback. */

import { encode } from "gpt-tokenizer";

/** Counts model-input text in tokens. */
export interface TokenCounter {
	/** @param text Text to count. @returns Number of estimated or encoded tokens. */
	count(text: string): number;
	/** Stable identifier describing the counter and its precision. */
	readonly name: string;
}

/** Counts tokens using the `gpt-tokenizer` default encoding. */
export class GptTokenizerCounter implements TokenCounter {
	readonly name = "gpt-tokenizer-default";

	/**
	 * Counts text with the package's GPT-compatible encoding.
	 * @param text Input text.
	 * @returns Exact token count for the selected package encoding.
	 */
	count(text: string): number {
		return encode(text).length;
	}
}

/** Characters represented by one approximate token for ASCII word text. */
const ASCII_WORD_CHARS_PER_TOKEN = 4;
/** Characters represented by one approximate token for non-ASCII text. */
const NON_ASCII_CHARS_PER_TOKEN = 1.5;
/** Added estimate for each Unicode punctuation character. */
const PUNCTUATION_TOKEN_WEIGHT = 1;
const asciiWordCharacterPattern = /^[A-Za-z0-9_]$/;
const punctuationPattern = /^\p{P}$/u;

/**
 * Fallback-only token estimate based on character classes.
 * Error bars are typically around +/-30% for ordinary English and can exceed +/-50% for code, dense punctuation, or non-English text; this is not a hard token limit.
 */
export class HeuristicTokenCounter implements TokenCounter {
	readonly name = "heuristic-estimate-NOT-A-HARD-LIMIT";

	/**
	 * Estimates tokens from ASCII words, non-ASCII characters, and punctuation.
	 * @param text Input text.
	 * @returns Approximate token count; the value may be fractional.
	 */
	count(text: string): number {
		let asciiWordCharacterCount = 0;
		let nonAsciiCharacterCount = 0;
		let punctuationCount = 0;

		for (const character of text) {
			const codePoint = character.codePointAt(0) ?? 0;
			if (codePoint <= 0x7f && asciiWordCharacterPattern.test(character)) {
				asciiWordCharacterCount += 1;
			}
		if (codePoint > 0x7f) {
				nonAsciiCharacterCount += 1;
			}
			if (punctuationPattern.test(character)) {
				punctuationCount += 1;
			}
		}

		return (
			asciiWordCharacterCount / ASCII_WORD_CHARS_PER_TOKEN +
			nonAsciiCharacterCount / NON_ASCII_CHARS_PER_TOKEN +
			punctuationCount * PUNCTUATION_TOKEN_WEIGHT
		);
	}
}