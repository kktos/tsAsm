import type { SymbolInfo } from "../assembler/polyasm.types";
import { commentRanges } from "../cli/format/comments";
import type { Place } from "./places";

export type ReadSource = (file: string) => string | undefined;

type Tag = "param" | "in" | "out";

interface DocItem {
	name: string;
	description: string;
}

export interface SymbolDocs {
	summary: string;
	tags: Record<Tag, DocItem[]>;
}

/** The standalone doc block immediately above a supported symbol's definition. */
export function symbolDocs(target: Place, kind: SymbolInfo["kind"], readSource?: ReadSource): SymbolDocs | undefined {
	const source = readSource?.(target.file);
	if (!source || target.line < 2) return undefined;
	const lines = source.split("\n", target.line);
	if (!lines[target.line - 2]?.trimEnd().endsWith("*/") || !documentedDefinition(lines[target.line - 1] ?? "", target.column, kind)) return undefined;
	const before = lines.slice(0, -1).join("\n");
	let last: { start: number; end: number } | undefined;
	for (const span of commentRanges(before)) last = span;
	if (!last || !before.startsWith("/**", last.start) || last.end !== before.trimEnd().length) return undefined;
	if (before.slice(before.lastIndexOf("\n", last.start - 1) + 1, last.start).trim()) return undefined;
	return parseDocs(before.slice(last.start + 3, last.end - 2));
}

function documentedDefinition(line: string, column: number, kind: SymbolInfo["kind"]): boolean {
	switch (kind) {
		case "macro":
			return /^\s*\.macro\s/i.test(line);
		case "function":
			return /^\s*\.(?:fn|function)\s/i.test(line);
		case "constant":
			return /^\s*\.struct\s/i.test(line);
		case "label":
		case "anonymous label":
			return /^\s*(?:\.proc(?:edure)?\s+)?$/i.test(line.slice(0, column - 1));
		default:
			return false;
	}
}

function parseDocs(body: string): SymbolDocs {
	const tags: SymbolDocs["tags"] = { param: [], in: [], out: [] };
	const summary: string[] = [];
	let current: { tag: Tag; name: string; lines: string[] } | undefined;
	const finishTag = () => {
		if (current) tags[current.tag].push({ name: current.name, description: current.lines.join("\n").trim() });
	};
	for (const raw of body.split("\n")) {
		const line = raw.trimEnd().replace(/^\s*\* ?/, "");
		const match = /^\s*@(param|in|out)\s+(\S+)(?:\s+-\s+|\s+|$)(.*)$/.exec(line);
		if (match) {
			finishTag();
			current = { tag: match[1] as Tag, name: (match[2] as string).replace(/^`|`$/g, ""), lines: [match[3] ?? ""] };
		} else (current?.lines ?? summary).push(line);
	}
	finishTag();
	return { summary: summary.join("\n").trim(), tags };
}

export function symbolDocsMarkdown({ summary, tags }: SymbolDocs): string {
	const sections = [summary];
	for (const [tag, title] of [
		["param", "Parameters"],
		["in", "Inputs"],
		["out", "Outputs"],
	] as const) {
		const items = tags[tag].map(({ name, description }) => `- \`${name}\`${description ? ` — ${description.replace(/\n/g, "\n  ")}` : ""}`);
		if (items.length) sections.push(`**${title}**\n\n${items.join("\n")}`);
	}
	return sections.filter(Boolean).join("\n\n");
}
