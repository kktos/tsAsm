import { describe, expect, it } from "vitest";
import { type Move, moveEdits, type PathEdit } from "../../vscode/moves";

/** The files, by absolute path. */
type Files = Record<string, string>;

/** Each source as it is once the edits are applied. */
function applied(files: Files, moves: Move[]): Files {
	const edits = moveEdits(moves, Object.keys(files), (file) => files[file]);
	const result: Files = {};
	for (const [file, text] of Object.entries(files)) {
		const mine = edits.filter((edit: PathEdit) => edit.file === file).sort((a, b) => b.start - a.start);
		result[file] = mine.reduce((out, { start, end, text: path }) => out.slice(0, start) + path + out.slice(end), text);
	}
	return result;
}

describe("VS Code: files moved", () => {
	const main = `.include "lib/macros.asm"\n.incbin "gfx/logo.bin"\n`;

	it("follows a file moved to another folder", () => {
		const files = { "/p/main.asm": main, "/p/lib/macros.asm": "" };
		expect(applied(files, [{ from: "/p/lib/macros.asm", to: "/p/common/macros.asm" }])["/p/main.asm"]).toBe(
			`.include "common/macros.asm"\n.incbin "gfx/logo.bin"\n`,
		);
	});

	it("follows a file that isn't a source, and a renamed one", () => {
		const files = { "/p/main.asm": main };
		expect(applied(files, [{ from: "/p/gfx/logo.bin", to: "/p/gfx/title.bin" }])["/p/main.asm"]).toBe(
			`.include "lib/macros.asm"\n.incbin "gfx/title.bin"\n`,
		);
	});

	it("follows a folder moved, for the files under it", () => {
		const files = { "/p/main.asm": main, "/p/lib/macros.asm": "" };
		expect(applied(files, [{ from: "/p/lib", to: "/p/src/lib" }])["/p/main.asm"]).toBe(`.include "src/lib/macros.asm"\n.incbin "gfx/logo.bin"\n`);
	});

	it("doesn't take a folder for another that starts with its name", () => {
		const files = { "/p/main.asm": `.include "lib2/a.asm"\n` };
		expect(moveEdits([{ from: "/p/lib", to: "/p/x" }], Object.keys(files), (file) => files[file as keyof typeof files])).toEqual([]);
	});

	it("rewrites the paths of a source that moved", () => {
		const files = { "/p/main.asm": "", "/p/boot/loader.asm": `.include "../lib/macros.asm"\n.include "sub/a.asm"\n`, "/p/lib/macros.asm": "" };
		const result = applied(files, [{ from: "/p/boot/loader.asm", to: "/p/loader.asm" }]);
		expect(result["/p/boot/loader.asm"]).toBe(`.include "lib/macros.asm"\n.include "boot/sub/a.asm"\n`);
	});

	it("leaves alone what a folder moved with its files keeps", () => {
		const files = { "/p/boot/loader.asm": `.include "a.asm"\n`, "/p/boot/a.asm": "" };
		expect(moveEdits([{ from: "/p/boot", to: "/p/start" }], Object.keys(files), (file) => files[file as keyof typeof files])).toEqual([]);
	});

	it("goes up when the file moved to a folder above", () => {
		const files = { "/p/a/main.asm": `.include "../lib/m.asm"\n`, "/p/lib/m.asm": "" };
		expect(applied(files, [{ from: "/p/lib/m.asm", to: "/p/m.asm" }])["/p/a/main.asm"]).toBe(`.include "../m.asm"\n`);
	});

	it("keeps the style of the path: its ./, its /, its quote", () => {
		const files = { "/p/main.asm": `.include "./lib/m.asm"\n.include "/lib/m.asm"\n.include './lib/m.asm'\n` };
		expect(applied(files, [{ from: "/p/lib/m.asm", to: "/p/common/m.asm" }])["/p/main.asm"]).toBe(
			`.include "./common/m.asm"\n.include "/common/m.asm"\n.include './common/m.asm'\n`,
		);
	});

	it("looks into a linker script, with its # comments", () => {
		const files = { "/p/game.linker.asm": `# .include "lib/m.asm"\n.include "lib/m.asm"\n` };
		expect(applied(files, [{ from: "/p/lib/m.asm", to: "/p/m.asm" }])["/p/game.linker.asm"]).toBe(`# .include "lib/m.asm"\n.include "m.asm"\n`);
	});

	it("escapes what the string needs", () => {
		const files = { "/p/main.asm": `.include "lib/m.asm"\n.include 'lib/m.asm'\n` };
		expect(applied(files, [{ from: "/p/lib/m.asm", to: '/p/it\'s "x"/m.asm' }])["/p/main.asm"]).toBe(
			`.include "it's \\"x\\"/m.asm"\n.include 'it\\'s "x"/m.asm'\n`,
		);
	});

	it("reads a Windows path", () => {
		const files: Files = { "C:\\p\\main.asm": `.include "lib/m.asm"\n` };
		const edits = moveEdits([{ from: "C:\\p\\lib\\m.asm", to: "C:\\p\\common\\m.asm" }], Object.keys(files), (file) => files[file], "win32");
		expect(edits.map(({ text }) => text)).toEqual(["common/m.asm"]);
	});

	it("skips a source it can't read", () => {
		expect(moveEdits([{ from: "/p/a", to: "/p/b" }], ["/p/main.asm"], () => undefined)).toEqual([]);
	});
});
