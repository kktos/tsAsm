/**
 * include-tree.ts
 *
 * * The include tree of a project, from the `.include` directives its last assembly read (`Analysis.includes`): what a
 *   file includes, and what includes it. The views are in `include-view.ts`.
 */

import type { IncludeEdge } from "./analysis";

/** A file in the tree, and the `.include` that put it there: absent at the root. */
export interface IncludeNode {
	file: string;
	/** The `.include` directive, in the parent file for what a file includes, in this file for what includes it. */
	at?: { file: string; line: number; column: number };
	children: IncludeNode[];
}

/** The files `root` includes, each under the file with the `.include`, in the order of the directives. */
export function includesOf(edges: IncludeEdge[], root: string): IncludeNode {
	const build = (file: string, at: IncludeNode["at"], chain: string[]): IncludeNode => {
		const children = edges
			.filter((edge) => edge.from === file)
			.sort((a, b) => a.line - b.line || a.column - b.column)
			// A file read twice from one directive (a loop, a macro) is one child; the assembler refuses a cycle, the chain a doubt.
			.filter((edge, index, all) => all.findIndex((other) => other.to === edge.to && other.line === edge.line && other.column === edge.column) === index)
			.filter((edge) => !chain.includes(edge.to))
			.map((edge) => build(edge.to, { file: edge.from, line: edge.line, column: edge.column }, [...chain, file]));
		return at ? { file, at, children } : { file, children };
	};
	return build(root, undefined, []);
}

/** The files that include `file`, each with the files that include it, up to the source: each `.include` once. */
export function includedBy(edges: IncludeEdge[], file: string): IncludeNode {
	const build = (target: string, at: IncludeNode["at"], chain: string[]): IncludeNode => {
		const children = edges
			.filter((edge) => edge.to === target)
			.sort((a, b) => a.from.localeCompare(b.from) || a.line - b.line || a.column - b.column)
			.filter(
				(edge, index, all) => all.findIndex((other) => other.from === edge.from && other.line === edge.line && other.column === edge.column) === index,
			)
			.filter((edge) => !chain.includes(edge.from))
			.map((edge) => build(edge.from, { file: edge.from, line: edge.line, column: edge.column }, [...chain, target]));
		return at ? { file: target, at, children } : { file: target, children };
	};
	return build(file, undefined, []);
}
