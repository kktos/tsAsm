import { describe, expect, it } from "vitest";
import { Assembler } from "../../assembler/polyasm";
import { Cpu65C02Handler } from "../../cpu/cpu65c02.class";
import { MockFileHandler } from "../mockfilehandler.class";

const makeAssembler = () => new Assembler(new Cpu65C02Handler(), new MockFileHandler());

describe(".CONST directive", () => {
	it("defines an identifier and resolves a forward reference in its value", () => {
		const asm = makeAssembler();
		asm.assemble(".const value = later + 1\nlater .equ 9");
		expect(asm.symbolTable.findSymbol("value")?.symbol).toMatchObject({ isConstant: true, value: 10 });
	});

	it("defines enum constants in the macro caller's namespace", () => {
		const asm = makeAssembler();
		asm.assemble(`
.macro enum members
    .for member of members AS id FROM 0
        .const (member) = id
    .end
.end
.namespace color
    enum ["black", "red", "white"]
    .const last = white
.end namespace
.const lastColor = color::last
.db color::black, color::red, color::white, lastColor
`);
		expect(asm.link()).toEqual([0, 1, 2, 2]);
		expect(asm.symbolTable.findSymbol("color::red")?.symbol).toMatchObject({ isConstant: true });
	});

	it.each([
		["video::width", "VIDEO::WIDTH"],
		['"video" + "::width"', "video::width"],
	])("rejects a qualified definition name %s", (source, name) => {
		const asm = makeAssembler();
		expect(() => asm.assemble(`.namespace video\n.end namespace\n.const ${source} = 40`)).toThrow(`Invalid identifier for symbol name: ${name}.`);
	});

	it.each([
		["value = 2", "Can't redefine constant 'VALUE'."],
		[".let value = 2", "Can't redefine constant 'VALUE'."],
		[".const value = 2", "Symbol 'VALUE' redefined."],
		[".if .pass == 2\n.let value = 2\n.end", "Can't redefine constant 'VALUE'."],
		[".if .pass == 2\nvalue .equ 2\n.end", "Can't redefine constant 'VALUE'."],
	])("rejects reassignment with %s", (source, message) => {
		const asm = makeAssembler();
		expect(() => asm.assemble(`.const value = 1\n${source}`)).toThrow(message);
	});

	it("does not resolve a pass-one constant from a different macro call", () => {
		const asm = makeAssembler();
		expect(() =>
			asm.assemble(`
.macro makeConstant n
    .const value = n
.end
.if .pass == 1
    makeConstant 1
.else
    makeConstant 2
.end
`),
		).toThrow("Symbol 'VALUE' redefined.");
	});

	it("keeps a function's constants local to each call", () => {
		const asm = makeAssembler();
		asm.assemble(`
.const value = 5
.fn f(n)
    .const value = n + 1
    .return value
.end
.db f(1), f(2), value
`);
		expect(asm.link()).toEqual([2, 3, 5]);
	});
});
