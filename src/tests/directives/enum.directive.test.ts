import { describe, expect, it } from "vitest";
import { Assembler } from "../../assembler/polyasm";
import { Cpu65C02Handler } from "../../cpu/cpu65c02.class";
import { MockFileHandler } from "../mockfilehandler.class";

const makeAssembler = () => new Assembler(new Cpu65C02Handler(), new MockFileHandler());

describe(".enum", () => {
	it("spreads declared values in order, preserving aliases and skipping empty enums", () => {
		const asm = makeAssembler();
		asm.assemble(`
.enum Color { red = 5, black = 0, alias = red }
.enum Empty {}
before:
.db 9, ...color, ...Empty, 8
after:
.db after - before
`);
		expect(asm.link()).toEqual([9, 5, 0, 5, 8, 5]);
	});

	it("spreads enum arguments passed to macros using the directive's element width", () => {
		const asm = makeAssembler();
		asm.assemble(`
.macro words values
    .dw ...values
.end
.enum Mode { wide = $1234, narrow = 3 }
words Mode
.dl ...Mode
`);
		expect(asm.link()).toEqual([0x34, 0x12, 3, 0, 0x34, 0x12, 0, 0, 3, 0, 0, 0]);
	});

	it.each([
		[".db ...Color\n.enum Color { red }", "'COLOR' must be defined before it is used here"],
		[".enum Color { red = 256 }\n.db ...Color", "256 doesn't fit in a byte"],
		[".enum Color { red }\n.text ...Color", "'COLOR' must be defined before it is used here"],
	])("validates enum spreads in %s", (source, message) => {
		expect(() => makeAssembler().assemble(source)).toThrow(message);
	});

	it("defines namespaced constants without emitting bytes and resumes after each explicit value", () => {
		const asm = makeAssembler();
		asm.assemble(`
base .equ 2
.enum Color
    black
    red = base + 3
    white
    blue = white + 4
    green
    alias = green
.end
.db color::black, Color::red, Color::white, Color::blue, Color::green, Color::alias
`);
		expect(asm.link()).toEqual([0, 5, 6, 10, 11, 11]);
		expect(asm.symbolTable.findSymbol("COLOR::WHITE")?.symbol).toMatchObject({ isConstant: true, line: 6 });
		expect(asm.symbolTable.lookupSymbol("white")).toBeUndefined();
	});

	it("counts declared members with .size(), including members that share a value", () => {
		const asm = makeAssembler();
		asm.assemble(`
.db .size(Color)
.enum Color { black = -2, red = 5, alias = red }
.enum Empty {}
.macro emitSize name
    .db .size(name)
.end
.db .size(color), .size("Color"), .size(Empty)
emitSize Color
`);
		expect(asm.link()).toEqual([3, 3, 3, 0, 3]);
	});

	it("accepts comma-separated members in either block form, including trailing commas", () => {
		const asm = makeAssembler();
		asm.assemble(`
.enum Color { black, red = .iif(1, [4, 5][1], 0), white, }
.enum Mode
    ready = -1, running, ; optional comma before a line break
    waiting
    stopped = waiting + 2, paused
.end
.db Color::black, Color::red, Color::white, Mode::ready, Mode::running, Mode::waiting, Mode::stopped, Mode::paused
`);
		expect(asm.link()).toEqual([0, 5, 6, 255, 0, 1, 3, 4]);
	});

	it("reads either block form inside another block and restores the enclosing namespace", () => {
		const asm = makeAssembler();
		asm.assemble(`
.namespace video
    bias .equ 8
    .if 1
        .enum Color {
            red = .iif(1, bias, 0)
            white
        }
        .enum Mode
            ready = -1
            running
        .end
    .else
        .enum Ignored { skip }
    .end
    after .equ bias + 3
.end namespace
.db Color::red, Color::white, Mode::ready, Mode::running, video::after
`);
		expect(asm.link()).toEqual([8, 9, 255, 0, 11]);
		expect(asm.symbolTable.lookupSymbol("Ignored::skip")).toBeUndefined();
	});

	it("works inside a macro and reads its expressions with the macro parameters", () => {
		const asm = makeAssembler();
		asm.assemble(`
.macro palette start
    .enum Color {
        black = start
        red
    }
.end
palette 10
.db Color::black, Color::red
`);
		expect(asm.link()).toEqual([10, 11]);
	});

	it.each([
		[".enum Color {}\n.namespace color", "enum", "namespace", 12],
		[".namespace Color\n.end namespace\n.enum color {}", "namespace", "enum", 7],
		[".enum Color {}\n.enum color { red }", "enum", "enum", 7],
	])("keeps the first declaration in %j", (source, first, second, column) => {
		const asm = makeAssembler();
		expect(() => asm.assemble(source)).toThrow(
			expect.objectContaining({
				message: `Can't declare ${second} 'COLOR': the name belongs to an existing ${first}.`,
				location: expect.objectContaining({ line: source.split("\n").length, column }),
				notes: [expect.objectContaining({ message: `${first} first declared here`, location: expect.objectContaining({ line: 1 }) })],
			}),
		);
	});

	it("still lets a namespace reopen under the same name", () => {
		const asm = makeAssembler();
		asm.assemble(`
			.namespace Color
				red .equ 12
			.end namespace
			.namespace color
				green .equ red + 1
			.end namespace
			.db Color::red, Color::green
		`);
		expect(asm.link()).toEqual([12, 13]);
	});

	it.each(["Color::extra .equ 3", "Color::extra = 3", "Color::red = 3"])("rejects a qualified write into an enum: %s", (source) => {
		expect(() => makeAssembler().assemble(`.enum Color { red }\n${source}`)).toThrow("Can't write to enum 'COLOR'.");
	});

	it.each([
		[".enum\n.end", ".ENUM needs a name."],
		[".enum { red, white }", ".ENUM needs a name."],
		[".enum Outer::Color { red }", "An enum name must be unqualified."],
		[".namespace Outer\n.end namespace\n.enum Color { Outer::red }", "An enum member name must be unqualified."],
		[".enum Color\nred\n", "Missing .END for the .ENUM block."],
		[".enum Color\n.byte 5\n.end", "Expected an enum member name."],
		[".enum Color { , red }", "Expected an enum member name."],
		[".enum Color { red,, white }", "Expected an enum member name."],
		[".enum Color { red 5 }", "Expected '=' after the enum member name."],
		[".enum Color { red = }", "Missing expression."],
		[".enum Color { red =, white }", "Missing expression."],
		[".enum Color { red = 3 / 2 }", "An enum value must be a safe integer."],
		[".enum Color { red = later }\nlater .equ 9", "Undefined symbol 'LATER'."],
		[".enum Color\nred\nRED = 2\n.end", "Symbol 'COLOR::RED' redefined."],
	])("rejects invalid input %s", (source, message) => {
		expect(() => makeAssembler().assemble(source)).toThrow(message);
	});
});
