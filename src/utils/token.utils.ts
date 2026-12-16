import type { Token } from "../shared/lexer/lexer.class";

/** Groups a tokenized block by source line. */
export function* tokensByLine(tokens: Token[]): Generator<Token[]> {
	let line: Token[] = [];
	for (const token of tokens) {
		if (token.type === "EOF") continue;
		if (line.length && token.line !== line[0]?.line) {
			yield line;
			line = [];
		}
		line.push(token);
	}
	if (line.length) yield line;
}

/** +1 for a `(` or `[` operator, -1 for a `)` or `]`, else 0: a comma only separates arguments outside them. A string `"("` isn't one. */
export function nestingDelta(token: Token): number {
	if (token.type !== "OPERATOR") return 0;
	if (token.value === "(" || token.value === "[") return 1;
	if (token.value === ")" || token.value === "]") return -1;
	return 0;
}

/** Index of the first comma outside `( )` and `[ ]`, or -1: `.min(1,2), [3,4][0]` splits at the second comma. */
export function findTopLevelComma(tokens: Token[]): number {
	let depth = 0;
	for (const [index, token] of tokens.entries()) {
		if (token.type === "COMMA" && depth <= 0) return index;
		depth += nestingDelta(token);
	}
	return -1;
}

/** Index of the `)` or `]` that closes the `(` or `[` at `open`, skipping nested `( )` and `[ ]`, or -1 if it's never closed. */
export function findClosingBracket(tokens: Token[], open: number): number {
	const closer = tokens[open]?.value === "[" ? "]" : ")";
	let depth = 0;
	for (let index = open; index < tokens.length; index++) {
		const token = tokens[index] as Token;
		depth += nestingDelta(token);
		if (depth === 0) return token.value === closer ? index : -1;
	}
	return -1;
}

/** The token as written: its raw text, else its value. */
export function tokenText(token: Token): string {
	if (token.type === "STRING") return `"${token.value}"`;
	return String(token.raw ?? token.value);
}

/** True when `right` starts right where `left` ends, on the same line: `.db`, `.len(`, not `. db` or `.len (`. */
export function isGlued(left: Token | null | undefined, right: Token | null | undefined): boolean {
	if (!left || !right || left.line !== right.line) return false;
	return right.column === left.column + String(left.raw ?? left.value).length;
}
