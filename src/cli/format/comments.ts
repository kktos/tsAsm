/**
 * comments.ts
 *
 * * A source's comments blanked out, for the readers of its text: the blocks, the links, the formatter.
 */

/**
 * The source with its comments made spaces, its line breaks kept: what a comment says isn't read, and the offsets stay.
 * A line comment starts with `commentChar` or `//`.
 */
export function blankComments(source: string, commentChar = ";"): string {
	let text = "";
	let cursor = 0;
	for (const { start, end } of commentRanges(source, commentChar)) {
		text += source.slice(cursor, start) + source.slice(start, end).replace(/[^\n]/g, " ");
		cursor = end;
	}
	return text + source.slice(cursor);
}

/** The source's comment spans, with `end` after the last character. */
export function* commentRanges(source: string, commentChar = ";"): Generator<{ start: number; end: number }> {
	let quote: string | undefined;
	for (let i = 0; i < source.length; i++) {
		const char = source[i] as string;
		if (quote) {
			if (char === "\\" && source[i + 1] !== "\n") {
				i++;
				continue;
			}
			if (char === quote || char === "\n") quote = undefined;
			continue;
		}
		if (char === '"' || char === "'") quote = char;
		else if (char === commentChar || source.startsWith("//", i) || source.startsWith("/*", i)) {
			const block = source.startsWith("/*", i);
			const end = block ? source.indexOf("*/", i + 2) : source.indexOf("\n", i);
			const stop = end < 0 ? source.length : block ? end + 2 : end;
			yield { start: i, end: stop };
			i = stop - 1;
		}
	}
}
