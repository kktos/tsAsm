/**
 * links.ts
 *
 * * The file paths of a source the VS Code extension links to: `.include`, `.incbin` and `.define … from`; in a linker
 *   script, `.include`.
 * * Without the vscode module, so it can be tested.
 */

import { blankComments } from "../cli/format/comments";

/** What reads the file: `.include`, `.incbin`, `.define … from`. */
export type LinkKind = "include" | "incbin" | "define";

/** A path in the source: `start` and `end` are the offsets of its text, between the quotes. */
export type FileLink = { start: number; end: number; path: string; kind: LinkKind };

const STRING = String.raw`("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')`;
/** The start of a statement and its label, if any: a label doesn't start with a dot. */
const HEAD = String.raw`(?:^|[{}])[ \t]*(?:[^\s.{}][^\s{}]*[ \t]+)?`;
const END = String.raw`[ \t]*(?=$|[{}])`;

const DEFINE = String.raw`\.define[ \t]+[A-Za-z_]\w*(?:[ \t]+as[ \t]+[A-Za-z_]\w*)?[ \t]+from`;
/** Each statement's regexp, its directive in the first group, its string, when it's whole, in the last. */
const STATEMENTS = [
	new RegExp(String.raw`${HEAD}\.(include|incbin)[ \t]+${STRING}${END}`, "gim"),
	new RegExp(String.raw`${HEAD}(${DEFINE})[ \t]+${STRING}${END}`, "gim"),
];
const LINKER_STATEMENTS = [new RegExp(String.raw`${HEAD}\.(include)[ \t]+${STRING}${END}`, "gim")];
/** The same up to a string not closed yet, at the end of what's before the cursor. */
const TYPING = [
	new RegExp(String.raw`${HEAD}\.(include|incbin)[ \t]+["']([^"'\n]*)$`, "i"),
	new RegExp(String.raw`${HEAD}(${DEFINE})[ \t]+["']([^"'\n]*)$`, "i"),
];

/**
 * The paths written as a string alone: one built by an expression (`"gfx/" + name`) is only known when it's assembled.
 * A path is relative to the file it's in, as the assembler reads it, except in a macro body: there it's relative to
 * the file the macro is called from, which only the assembly knows. A linker script's comments start with `#`, not `;`.
 */
export function findFileLinks(source: string, { linker = false } = {}): FileLink[] {
	const text = blankComments(source, linker ? "#" : ";");
	const links: FileLink[] = [];
	for (const statement of linker ? LINKER_STATEMENTS : STATEMENTS) {
		for (const match of text.matchAll(statement)) {
			const literal = match[2] as string;
			const start = match.index + match[0].lastIndexOf(literal) + 1;
			links.push({ start, end: start + literal.length - 2, path: unescape(literal.slice(1, -1)), kind: kindOf(match[1] as string) });
		}
	}
	return links.sort((a, b) => a.start - b.start);
}

const kindOf = (directive: string): LinkKind => (/^\.?define/i.test(directive) ? "define" : (directive.toLowerCase() as LinkKind));

/**
 * The path being typed, if `before`, the line up to the cursor, ends inside the string of one: the chars typed since the quote,
 * as written, and the directive. The string needn't be closed.
 */
export function pathBeingTyped(before: string, { linker = false } = {}): { kind: LinkKind; typed: string } | undefined {
	const code = blankComments(before, linker ? "#" : ";");
	for (const statement of TYPING) {
		const match = statement.exec(code);
		if (!match) continue;
		const kind = kindOf(match[1] as string);
		if (linker && kind !== "include") return undefined;
		return { kind, typed: match[2] as string };
	}
	return undefined;
}

const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };

function unescape(text: string): string {
	return text.replace(/\\(x[0-9A-Fa-f]{2}|.)/g, (_, escape: string) =>
		escape.length === 3 ? String.fromCharCode(Number.parseInt(escape.slice(1), 16)) : (ESCAPES[escape] ?? escape),
	);
}
