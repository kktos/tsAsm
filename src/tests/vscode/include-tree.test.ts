import { describe, expect, it } from "vitest";
import { analyse, type IncludeEdge } from "../../vscode/analysis";
import { includedBy, includesOf } from "../../vscode/include-tree";

function analyseFiles(files: Record<string, string>) {
	return analyse("/p/proj.yaml", {
		readText(path) {
			const text = files[path];
			if (text === undefined) throw new Error(`ENOENT: no such file or directory, open '${path}'`);
			return text;
		},
		readBytes: () => [],
	});
}

const PROJECT = `
input:
  source: src/main.asm
`;

describe("VS Code include graph", () => {
	it("lists each .include read, in its file, even a file with no statement", () => {
		const { includes, source } = analyseFiles({
			"/p/proj.yaml": PROJECT,
			"/p/src/main.asm": `
	.include "lib/gfx.asm"
	nop
	.include "empty.asm"
`,
			"/p/src/lib/gfx.asm": `
	.include "../macros.asm"
`,
			"/p/src/empty.asm": "; nothing\n",
			"/p/src/macros.asm": "\t.macro m\n\tnop\n\t.end\n",
		});
		expect(source).toBe("/p/src/main.asm");
		expect(includes).toEqual([
			{ from: "/p/src/main.asm", to: "/p/src/lib/gfx.asm", line: 2, column: 2 },
			{ from: "/p/src/lib/gfx.asm", to: "/p/src/macros.asm", line: 2, column: 2 },
			{ from: "/p/src/main.asm", to: "/p/src/empty.asm", line: 4, column: 2 },
		]);
	});

	it("puts an .include in a macro body at the macro's file and line", () => {
		const { includes } = analyseFiles({
			"/p/proj.yaml": PROJECT,
			"/p/src/main.asm": `
.macro load
	.include "data.asm"
.end
	load
`,
			"/p/src/data.asm": "\tnop\n",
		});
		expect(includes?.map(({ from, to, line }) => `${from}:${line} -> ${to}`)).toEqual(["/p/src/main.asm:3 -> /p/src/data.asm"]);
	});
});

describe("VS Code include trees", () => {
	const edge = (from: string, to: string, line: number): IncludeEdge => ({ from, to, line, column: 2 });
	const edges = [edge("main", "b", 5), edge("main", "a", 2), edge("a", "c", 1), edge("b", "c", 1)];

	it("lists what a file includes, in the order of the directives", () => {
		const tree = includesOf(edges, "main");
		expect(tree.children.map(({ file }) => file)).toEqual(["a", "b"]);
		expect(tree.children[0]?.children.map(({ file }) => file)).toEqual(["c"]);
		expect(tree.children[0]?.at).toEqual({ file: "main", line: 2, column: 2 });
		expect(tree.at).toBeUndefined();
	});

	it("lists what includes a file, up to the source", () => {
		const tree = includedBy(edges, "c");
		expect(tree.children.map(({ file }) => file)).toEqual(["a", "b"]);
		expect(tree.children[0]?.at).toEqual({ file: "a", line: 1, column: 2 });
		expect(tree.children[0]?.children.map(({ file, at }) => [file, at?.line])).toEqual([["main", 2]]);
	});

	it("gives a file nothing includes, or includes nothing, no children", () => {
		expect(includedBy(edges, "main").children).toEqual([]);
		expect(includesOf(edges, "c").children).toEqual([]);
	});

	it("keeps each directive once, though it read its file several times", () => {
		const twice = [edge("main", "a", 2), edge("main", "a", 2)];
		expect(includesOf(twice, "main").children).toHaveLength(1);
		expect(includedBy(twice, "a").children).toHaveLength(1);
	});
});
