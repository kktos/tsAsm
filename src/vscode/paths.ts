/**
 * paths.ts
 *
 * * The file paths of `.include`, `.incbin` and `.define … from`, as the editor helps to write them: the files to complete
 *   a path with, and the fixes for a path whose file isn't there.
 * * Without the vscode module, so it can be tested.
 */

import { posix, win32 } from "node:path";
import type { LinkKind } from "./links";
import { escape, styled } from "./moves";

/** An entry of a folder. */
export interface DirEntry {
	name: string;
	folder: boolean;
}

/** The folder part of a path being typed, its last `/` included: `lib/` of `lib/ma`. */
export const folderOf = (typed: string) => typed.slice(0, typed.lastIndexOf("/") + 1);

/** The files the directive reads: its sources, its data. */
const WANTED: Record<LinkKind, (name: string, linker: boolean) => boolean> = {
	include: (name, linker) => /\.linker\.asm$/i.test(name) === linker && /\.asm$/i.test(name),
	incbin: () => true,
	define: (name) => /\.(?:ya?ml|json)$/i.test(name),
};

/** What a folder offers to complete a path of `kind` with: its folders, so as to go down, then the files it reads. */
export function pathChoices(kind: LinkKind, entries: DirEntry[], linker = false): DirEntry[] {
	return entries
		.filter(({ name, folder }) => !name.startsWith(".") && name !== "node_modules" && (folder || WANTED[kind](name, linker)))
		.sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
}

/** A fix for a path whose file isn't there. */
export interface PathFix {
	/** `create` the file, empty, at `target`; or write `text` in the path, to point at `target`. */
	action: "create" | "point";
	target: string;
	/** The path to write, as it is in the string literal. */
	text?: string;
}

/**
 * The fixes for `path`, written in `file`: point it at each of `candidates`, the files that have its name, the nearest
 * first, and for an `.include` create the file where the path says. The path keeps its style (moves.ts).
 */
export function pathFixes(
	file: string,
	path: string,
	kind: LinkKind,
	quote: string,
	candidates: string[],
	platform: "posix" | "win32" = process.platform === "win32" ? "win32" : "posix",
): PathFix[] {
	const system = platform === "win32" ? win32 : posix;
	const directory = system.dirname(file);
	const distance = (candidate: string) =>
		system
			.relative(directory, candidate)
			.split(system.sep)
			.filter((part) => part === "..").length;
	const fixes: PathFix[] = [...candidates]
		.sort((a, b) => distance(a) - distance(b) || a.length - b.length || a.localeCompare(b))
		.slice(0, MAX_CANDIDATES)
		.map((target) => ({
			action: "point",
			target,
			text: escape(styled(path, system.relative(directory, target).split(system.sep).join("/")), quote),
		}));
	// As the assembler joins it: a path starting with "/" is still relative to the file.
	if (kind === "include") fixes.push({ action: "create", target: system.join(directory, path) });
	return fixes;
}

const MAX_CANDIDATES = 5;
