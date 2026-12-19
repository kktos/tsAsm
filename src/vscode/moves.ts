/**
 * moves.ts
 *
 * * What a file or a folder moved does to the paths of `.include`, `.incbin` and `.define … from`: the ones pointing at
 *   what moved, and the ones in a source that moved, which are relative to where it was.
 * * A path keeps its style: a leading `./` or `/` stays, as does its quote. The rest is relative to the source, as the
 *   assembler reads it.
 * * Without the vscode module, so it can be tested.
 */

import { posix, win32 } from "node:path";
import { findFileLinks } from "./links";
import type { TextOf } from "./rename";

/** A file or a folder moved, by absolute path. */
export interface Move {
	from: string;
	to: string;
}

/** The text of a source to replace: `start` and `end` are offsets, the path's chars between the quotes. */
export interface PathEdit {
	file: string;
	start: number;
	end: number;
	text: string;
}

/** The new place of `file`, if it's what moved or in what moved. */
export function movedTo(file: string, moves: Move[], sep = posix.sep): string | undefined {
	for (const { from, to } of moves) {
		if (file === from) return to;
		if (file.startsWith(from + sep)) return to + file.slice(from.length);
	}
	return undefined;
}

/**
 * The edits of `sources`, the absolute paths of the files to look into, for `moves`: each edit is in the source as it is
 * before the move. A source that can't be read is left alone.
 */
export function moveEdits(
	moves: Move[],
	sources: string[],
	readText: TextOf,
	platform: "posix" | "win32" = process.platform === "win32" ? "win32" : "posix",
): PathEdit[] {
	const path = platform === "win32" ? win32 : posix;
	const edits: PathEdit[] = [];
	for (const file of sources) {
		const text = readText(file);
		if (text === undefined) continue;
		const newFile = movedTo(file, moves, path.sep) ?? file;
		const directory = path.dirname(file);
		const newDirectory = path.dirname(newFile);
		for (const link of findFileLinks(text, { linker: file.toLowerCase().endsWith(".linker.asm") })) {
			// As the assembler joins them: a path starting with "/" is still relative to the file.
			const target = path.join(directory, link.path);
			const newTarget = movedTo(target, moves, path.sep) ?? target;
			if (newTarget === target && newFile === file) continue;
			const written = styled(link.path, path.relative(newDirectory, newTarget).split(path.sep).join("/"));
			if (written === link.path) continue;
			edits.push({ file, start: link.start, end: link.end, text: escape(written, text[link.start - 1] as string) });
		}
	}
	return edits;
}

/** `path`, a relative path, written as `old` was: its leading `./` or `/`. */
export function styled(old: string, path: string): string {
	if (path.startsWith("../")) return path;
	if (old.startsWith("./")) return `./${path}`;
	if (old.startsWith("/")) return `/${path}`;
	return path;
}

/** A path as a string literal reads it: its quote and its backslashes escaped. */
export const escape = (path: string, quote: string) => path.replace(/[\\]/g, "\\\\").split(quote).join(`\\${quote}`);
