import { describe, expect, it } from "vitest";
import { analyse } from "../../vscode/analysis";
import { type Completion, complete, type SourceContext, signatureAt } from "../../vscode/completion";
import { language } from "../../vscode/language";

const LANGUAGE = language();

const project = (cpu = "6502") => `
input:
  source: main.asm
  cpu: ${cpu}
  segments:
    - { name: CODE, start: 0x1000, size: 0x100 }
`;

const MAIN = `
.macro clear addr, ...rest
	lda #0
.end
count = 3
	.function double(x) = x * 2
start:
:loop	dex
	bne :loop
.proc init
inner:	rts
.end
.namespace gfx
sprite:	rts
.end namespace
next:
:wait	nop
`;

/**
 * The context of the cursor, `|` in `edited`: the definitions from `main` assembled, as the last good assembly's;
 * `edited` is `main` with a line added at its end by default.
 */
function context(edited: string, main = MAIN, cpu = "6502", includes: Record<string, string> = {}): SourceContext {
	const texts: Record<string, string> = { ...includes, "/p/proj.yaml": project(cpu), "/p/main.asm": main };
	const analysis = analyse("/p/proj.yaml", {
		readText(path) {
			const text = texts[path];
			if (text === undefined) throw new Error(`ENOENT: no such file or directory, open '${path}'`);
			return text;
		},
		readBytes: () => [],
	});
	const text = edited.includes("\n") ? edited : `${main}${edited}`;
	const offset = text.indexOf("|");
	const lines = text.slice(0, offset).split("\n");
	return {
		text: text.replace("|", ""),
		line: lines.length,
		column: (lines.at(-1) as string).length + 1,
		language: LANGUAGE,
		cpu: analysis.cpu as string,
		definitions: analysis.index?.definitions() ?? [],
		namespaces: ["gfx"],
		file: "/p/main.asm",
	};
}

const labels = (items: Completion[], kind?: string) => items.filter((item) => !kind || item.kind === kind).map(({ label }) => label);

describe("VS Code completion", () => {
	it("gives the current CPU's mnemonics at a statement's start, after a label too, in the case typed", () => {
		const items = complete(context("\tLD|"));
		expect(labels(items, "mnemonic")).toContain("LDA");
		expect(labels(items, "mnemonic")).not.toContain("LDB");
		expect(labels(complete(context("here: ld|")), "mnemonic")).toContain("lda");
		expect(labels(complete(context("\t.cpu 6809\n\tld|")), "mnemonic")).toContain("ldb");
		expect(labels(complete(context("\tld|", MAIN, "6809")), "mnemonic")).toContain("ldb");
	});

	it("writes them as most of the file's mnemonics when nothing is typed yet", () => {
		expect(labels(complete(context("\t|")), "mnemonic")).toContain("lda");
		expect(labels(complete(context("\tLDA #0\n\tRTS\n\tNOP\n\t|")), "mnemonic")).toContain("LDA");
	});

	it("gives the macros at a statement's start, with their parameters", () => {
		expect(complete(context("\tcl|")).find(({ kind }) => kind === "macro")).toMatchObject({ label: "clear", detail: "addr, ...rest" });
	});

	it("offers the bare name in its namespace and the qualified name elsewhere", () => {
		const source = ".namespace gfx\n.macro ::draw(tile) {}\n.end namespace\n";
		const inside = context(source.replace(".end namespace", "\tdr|\n.end namespace"), source);
		expect(labels(complete(inside), "macro")).toContain("draw");
		expect(labels(complete(context("\tgfx::dr|", source)), "macro")).toEqual(["gfx::draw"]);
		expect(signatureAt(context("\tgfx::draw(|", source))?.label).toBe("gfx::draw(tile)");
	});

	it("gives the directives after a dot, a CPU's own only for it", () => {
		const items = labels(complete(context("\t.ma|")), "directive");
		expect(items).toContain(".macro");
		expect(items).toContain(".else");
		expect(items).toContain(".const");
		expect(items).toContain(".enum");
		expect(items).toContain(".union");
		expect(items).not.toContain(".=");
		const own = LANGUAGE.cpus.find(({ directives }) => directives.length > 0);
		if (own) {
			const name = `.${(own.directives[0] as string).toLowerCase()}`;
			expect(labels(complete(context(`\t.cpu ${own.name}\n\t.|`)), "directive")).toContain(name);
			expect(labels(complete(context("\t.|")), "directive")).not.toContain(name);
		}
	});

	it.each(["struct", "union"])("completes a named %s in top-level and embedded array reservations", (directive) => {
		const source = `.${directive} Value {\n    word .word\n    lo .byte\n}\n.struct Packet\n    values .res Value[2]\n.end\n`;
		for (const edited of ["    .res Va|[2]", source.replace("values .res Value[2]", "values .res Va|[2]")]) {
			expect(labels(complete(context(edited, source)), "constant")).toContain("Value");
		}
	});

	it("completes earlier enum members inside values and qualified members outside the block", () => {
		const source = ".const base = 5\n.enum Color { red = base\nwhite = red + 1\nblue\n}\n";
		const inside = complete(context(source.replace("red + 1", "r|"), source));
		expect(labels(inside, "constant")).toEqual(expect.arrayContaining(["base", "red"]));
		expect(labels(inside, "constant")).not.toContain("white");
		expect(labels(inside, "constant")).not.toContain("blue");
		expect(complete(context(source.replace("blue", "bl|"), source))).toEqual([]);
		expect(labels(complete(context(".db color::|", source)), "constant")).toEqual(["red", "white", "blue"]);
	});

	it("completes enum values after a member separator and inside a function call", () => {
		const source = ".enum Color { red, white = .iif(1, red, 0), blue }\n";
		const value = complete(context(source.replace("1, red", "1, r|"), source));
		expect(labels(value, "constant")).toEqual(["red"]);
		expect(complete(context(source.replace("blue", "bl|"), source))).toEqual([]);
	});

	it.each(["db", "byte", "dw", "word", "dl", "long"])("completes bare enum names after a .%s spread", (directive) => {
		const source = ".enum Color { red = 5, blue }\n.enum Empty {}\n.namespace gfx\n.end namespace\n";
		const line = `table: .${directive} 1, ...Co`;
		const items = complete(context(`${line}|`, source));
		expect(items).toContainEqual({ label: "Color", kind: "enum", insert: "Color", start: line.length - 1, end: line.length + 1 });
		expect(labels(items, "enum")).toEqual(["Color", "Empty"]);
	});

	it("offers earlier enum names only at a numeric data spread operand", () => {
		const source = ".enum Color {}\n; cursor\n.enum Later {}\n";
		const items = (line: string) => labels(complete(context(source.replace("; cursor", line), source)), "enum");
		expect(items(".db ...|")).toEqual(["Color"]);
		expect(items(".db ...   |")).toEqual(["Color"]);
		expect(items(".db |")).toEqual([]);
		expect(items(".text ...|")).toEqual([]);
		expect(items(".db .max(1, ...|")).toEqual([]);
	});

	it("completes enums declared in an include and keeps array symbols available", () => {
		const source = '.include "modes.asm"\n.const table = [1, 2]\n';
		const items = complete(context(".dw ...|", source, "6502", { "/p/modes.asm": ".enum Mode {}\n" }));
		expect(labels(items, "enum")).toEqual(["Mode"]);
		expect(labels(items, "constant")).toContain("table");
	});

	it("gives the symbols in scope in an operand, another namespace's qualified, and the namespaces", () => {
		const items = complete(context("\tlda |"));
		expect(labels(items).filter((label) => !label.startsWith("."))).toEqual(
			expect.arrayContaining(["count", "double", "start", "init", "gfx::sprite", "next", "gfx::"]),
		);
		expect(labels(items)).not.toContain("inner");
		expect(items.find(({ label }) => label === "count")).toMatchObject({ kind: "variable", detail: "variable = $03 (3)" });
		expect(items.find(({ label }) => label === "double")).toMatchObject({ insert: "double($1)", snippet: true, parameterHints: true });
	});

	it("gives a proc's symbols in it, a namespace's bare in it, and after its name and ::", () => {
		const inProc = MAIN.replace("inner:\trts", "inner:\trts\n\tjmp |");
		expect(labels(complete(context(inProc)))).toContain("inner");
		const inNamespace = MAIN.replace("sprite:\trts", "sprite:\trts\n\tjmp |");
		expect(labels(complete(context(inNamespace)))).toContain("sprite");
		const qualified = complete(context("\tjsr gfx::sp|"));
		expect(qualified.map(({ label, start, end }) => `${label} ${start}-${end}`)).toEqual(["sprite 11-13"]);
	});

	it("gives the local labels under the global label before the cursor", () => {
		expect(labels(complete(context("\tbne :|")))).toEqual([":wait"]);
		const inStart = MAIN.replace("\tbne :loop", "\tbne :|");
		expect(labels(complete(context(inStart)))).toEqual([":loop"]);
	});

	it("gives the system functions and variables after a dot in an operand", () => {
		const items = complete(context("\tlda #.p|"));
		expect(items.find(({ label }) => label === ".pad")).toMatchObject({
			kind: "system function",
			insert: ".pad($1)",
			detail: ".pad(value, width, fill?)",
			documentation: expect.stringContaining("padded"),
		});
		expect(items.find(({ label }) => label === ".pc")).toMatchObject({ kind: "system variable", insert: ".pc" });
	});

	it("gives .option's names and .cpu's CPUs", () => {
		const options = complete(context("\t.option local.p|"));
		expect(options.find(({ label }) => label === "local.prefix")).toMatchObject({ kind: "option", start: 10, end: 17 });
		expect(labels(complete(context("\t.cpu |")))).toEqual(LANGUAGE.cpus.map(({ name }) => name));
	});

	it("offers option literals with the source syntax each value requires", () => {
		expect(complete(context("\t.option listing.case up|"))).toContainEqual({
			label: "upper",
			kind: "option",
			insert: '"upper"',
			start: 23,
			end: 25,
		});
		expect(labels(complete(context("\t.option repeat.start |")), "option")).toEqual(["0", "1"]);
	});

	it("offers none and bare one-argument functions for charmap", () => {
		const main = `${MAIN}.fn pair(a, b) = a + b\n`;
		const items = complete(context("\t.OPTION CHARMAP |", main));
		expect(labels(items)).toEqual(["none", "double"]);
		expect(items.find(({ label }) => label === "double")).toMatchObject({ kind: "function", insert: "double" });
		expect(labels(complete(context("\t.option charmap |", "")))).toEqual(["none"]);
	});

	it("gives nothing in a comment or a string", () => {
		expect(complete(context("\tlda #0 ; ld|"))).toEqual([]);
		expect(complete(context('\t.db "ld|'))).toEqual([]);
	});
});

describe("VS Code signature help", () => {
	const help = (edited: string) => {
		const signature = signatureAt(context(edited));
		if (!signature) return undefined;
		const [start, end] = signature.parameters[signature.active] ?? [0, 0];
		return `${signature.label} @ ${signature.label.slice(start, end)}`;
	};

	it("tells a system function's parameters, and the one at the cursor", () => {
		expect(help("\tlda #.pad(1, |")).toBe(".pad(value, width, fill?) @ width");
		expect(help("\t.db .push(list, 1, 2, |")).toBe(".push(array, item…) @ item…");
		expect(help('\t.db .pad(.len("ab"), |')).toBe(".pad(value, width, fill?) @ width");
		expect(signatureAt(context("\tlda #.pad(1, |"))?.documentation).toContain("padded");
	});

	it("tells a function's and a macro's parameters, a rest one taking the others", () => {
		expect(help("\t.db double(|")).toBe("double(x) @ x");
		expect(help("\tclear $10|")).toBe("clear addr, ...rest @ addr");
		expect(help("\tclear $10, 1, (2, 3), |")).toBe("clear addr, ...rest @ ...rest");
		expect(help("here:\tclear(1, |")).toBe("clear(addr, ...rest) @ ...rest");
	});

	it("looks up macro documentation by parameter name for either call syntax", () => {
		const main = `/**
 * Writes bytes.
 * @param REST - Extra bytes.
 * @param addr - Address to write to.
 *   Can be a label.
 */
.macro clear addr, ...rest
.end
`;
		for (const call of ["\tclear $10, 1, |", "\tclear($10, 1, |"]) {
			const signature = signatureAt(context(call, main), () => main);
			expect(signature?.documentation).toBe("Writes bytes.");
			expect(signature?.parameterDocumentation).toEqual(["Address to write to.\n  Can be a label.", "Extra bytes."]);
			expect(signature?.active).toBe(1);
		}
	});

	it("shows a function's summary and parameter documentation at a call", () => {
		const source = `/**
 * Scales a value.
 * @param factor - Multiplier.
 * @param VALUE - Value to scale.
 */
.fn scale(value, factor) = value * factor
`;
		const signature = signatureAt(context(".db scale(5, |", source), () => source);
		expect(signature).toMatchObject({
			label: "scale(value, factor)",
			documentation: "Scales a value.",
			parameterDocumentation: ["Value to scale.", "Multiplier."],
			active: 1,
		});
	});

	it("shows documentation for the function named by a qualified call", () => {
		const source = `/** Scales a global value. */
.fn scale(value) = value
.namespace gfx
/** Scales a pixel. */
.fn scale(pixel) = pixel
.end namespace
`;
		expect(signatureAt(context(".db gfx::scale(|", source), () => source)).toMatchObject({
			label: "scale(pixel)",
			documentation: "Scales a pixel.",
		});
	});

	it("shows a macro parameter's default as written, with the parameter's spelling", () => {
		const source = ".macro Box w, h = w, area = (w*h)\n.end\n";
		expect(signatureAt(context("\tBox 1, |", source))?.label).toBe("Box w, h = w, area = (w*h)");
		const signature = signatureAt(context("\tBox 1, |", source));
		const [start, end] = signature?.parameters[signature.active] ?? [0, 0];
		expect(signature?.label.slice(start, end)).toBe("h = w");
	});

	it("tells nothing out of a call", () => {
		expect(help("\tlda #1|")).toBeUndefined();
		expect(help("\tclear|")).toBeUndefined();
	});
});
