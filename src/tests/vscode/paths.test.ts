import { describe, expect, it } from "vitest";
import { findFileLinks, pathBeingTyped } from "../../vscode/links";
import { folderOf, pathChoices, pathFixes } from "../../vscode/paths";

const entries = [
	{ name: "main.asm", folder: false },
	{ name: "game.linker.asm", folder: false },
	{ name: "logo.bin", folder: false },
	{ name: "levels.yml", folder: false },
	{ name: "table.JSON", folder: false },
	{ name: "lib", folder: true },
	{ name: ".git", folder: true },
	{ name: "node_modules", folder: true },
];
const names = (choices: { name: string }[]) => choices.map(({ name }) => name);

describe("VS Code path completion", () => {
	it("finds the path being typed, its string closed or not", () => {
		expect(pathBeingTyped('\t.include "lib/ma')).toEqual({ kind: "include", typed: "lib/ma" });
		expect(pathBeingTyped(`start: .INCBIN 'gfx/`)).toEqual({ kind: "incbin", typed: "gfx/" });
		expect(pathBeingTyped('.define levels as json from "da')).toEqual({ kind: "define", typed: "da" });
		expect(pathBeingTyped('.include "')).toEqual({ kind: "include", typed: "" });
	});

	it("finds nothing outside a path", () => {
		expect(pathBeingTyped('.include "lib/a.asm"')).toBeUndefined();
		expect(pathBeingTyped('.include "lib/a.asm" ; "x')).toBeUndefined();
		expect(pathBeingTyped('; .include "lib/')).toBeUndefined();
		expect(pathBeingTyped('.db "lib/')).toBeUndefined();
		expect(pathBeingTyped('.include "gfx/" + "n')).toBeUndefined();
	});

	it("reads a linker script's .include only, its comments starting with #", () => {
		expect(pathBeingTyped('.include "lib/', { linker: true })).toEqual({ kind: "include", typed: "lib/" });
		expect(pathBeingTyped('.incbin "lib/', { linker: true })).toBeUndefined();
		expect(pathBeingTyped('# .include "lib/', { linker: true })).toBeUndefined();
	});

	it("gives the kind of each link", () => {
		const source = `.include "a.asm"\n.incbin "b.bin"\n.define t from "c.yml"\n`;
		expect(findFileLinks(source).map(({ kind }) => kind)).toEqual(["include", "incbin", "define"]);
	});

	it("tells the folder part of what's typed", () => {
		expect(folderOf("lib/ma")).toBe("lib/");
		expect(folderOf("a/b/")).toBe("a/b/");
		expect(folderOf("ma")).toBe("");
		expect(folderOf("")).toBe("");
	});

	it("offers the folders, then the files the directive reads", () => {
		expect(names(pathChoices("include", entries))).toEqual(["lib", "main.asm"]);
		expect(names(pathChoices("include", entries, true))).toEqual(["lib", "game.linker.asm"]);
		expect(names(pathChoices("incbin", entries))).toEqual(["lib", "game.linker.asm", "levels.yml", "logo.bin", "main.asm", "table.JSON"]);
		expect(names(pathChoices("define", entries))).toEqual(["lib", "levels.yml", "table.JSON"]);
	});
});

describe("VS Code fixes for a file not found", () => {
	const file = "/p/src/main.asm";

	it("points the path at each file of that name, the nearest first, and creates an include's file", () => {
		const candidates = ["/p/other/deep/er/macros.asm", "/p/common/macros.asm", "/p/src/common/macros.asm"];
		expect(pathFixes(file, "lib/macros.asm", "include", '"', candidates)).toEqual([
			{ action: "point", target: "/p/src/common/macros.asm", text: "common/macros.asm" },
			{ action: "point", target: "/p/common/macros.asm", text: "../common/macros.asm" },
			{ action: "point", target: "/p/other/deep/er/macros.asm", text: "../other/deep/er/macros.asm" },
			{ action: "create", target: "/p/src/lib/macros.asm" },
		]);
	});

	it("keeps at most five candidates", () => {
		const candidates = [1, 2, 3, 4, 5, 6, 7].map((n) => `/p/d${n}/m.asm`);
		expect(pathFixes(file, "m.asm", "include", '"', candidates).filter(({ action }) => action === "point")).toHaveLength(5);
	});

	it("creates the file of an .include only", () => {
		expect(pathFixes(file, "logo.bin", "incbin", '"', [])).toEqual([]);
		expect(pathFixes(file, "levels.yml", "define", '"', ["/p/data/levels.yml"])).toEqual([
			{ action: "point", target: "/p/data/levels.yml", text: "../data/levels.yml" },
		]);
	});

	it("keeps the style of the path: its ./, its / and its quote", () => {
		expect(pathFixes(file, "./lib/m.asm", "incbin", '"', ["/p/src/c/m.asm"])[0]?.text).toBe("./c/m.asm");
		expect(pathFixes(file, "/lib/m.asm", "incbin", '"', ["/p/src/c/m.asm"])[0]?.text).toBe("/c/m.asm");
		expect(pathFixes(file, "m.asm", "incbin", "'", ["/p/src/it's/m.asm"])[0]?.text).toBe("it\\'s/m.asm");
	});

	it("creates the file where the path says, a leading / still relative", () => {
		expect(pathFixes(file, "/lib/m.asm", "include", '"', [])).toEqual([{ action: "create", target: "/p/src/lib/m.asm" }]);
	});
});
