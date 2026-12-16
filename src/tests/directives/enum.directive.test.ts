import { describe, expect, it } from "vitest";
import { Assembler } from "../../assembler/polyasm";
import { Cpu65C02Handler } from "../../cpu/cpu65c02.class";
import { MockFileHandler } from "../mockfilehandler.class";

const makeAssembler = () => new Assembler(new Cpu65C02Handler(), new MockFileHandler());

describe(".enum", () => {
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
		[".enum\n.end", ".ENUM needs a name."],
		[".enum { red, white }", ".ENUM needs a name."],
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
		[".enum Color { red }\n.namespace Color\nred = 9\n.end namespace", "Can't redefine constant 'COLOR::RED'."],
	])("rejects invalid input %s", (source, message) => {
		expect(() => makeAssembler().assemble(source)).toThrow(message);
	});
});
