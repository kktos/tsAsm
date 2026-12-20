import { commentRanges } from "../cli/format/comments";
import type { Place } from "./places";

export type ReadSource = (file: string) => string | undefined;

type Tag = "param" | "in" | "out";

interface DocItem {
	name: string;
	description: string;
}

export interface MacroDocs {
	summary: string;
	tags: Record<Tag, DocItem[]>;
}

/** The standalone doc block immediately above the macro definition. */
export function macroDocs(target: Place, readSource?: ReadSource): MacroDocs | undefined {
	const source = readSource?.(target.file);
	if (!source || target.line < 2) return undefined;
	const lines = source.split("\n", target.line);
	if (!/^\s*\.macro\s/i.test(lines[target.line - 1] ?? "") || !lines[target.line - 2]?.trimEnd().endsWith("*/")) return undefined;
	const before = lines.slice(0, -1).join("\n");
	let last: { start: number; end: number } | undefined;
	for (const span of commentRanges(before)) last = span;
	if (!last || !before.startsWith("/**", last.start) || last.end !== before.trimEnd().length) return undefined;
	if (before.slice(before.lastIndexOf("\n", last.start - 1) + 1, last.start).trim()) return undefined;
	return parseDocs(before.slice(last.start + 3, last.end - 2));
}

function parseDocs(body: string): MacroDocs {
	const tags: MacroDocs["tags"] = { param: [], in: [], out: [] };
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

export function macroDocsMarkdown({ summary, tags }: MacroDocs): string {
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
