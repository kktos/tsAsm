import { describe, expect, it } from "vitest";
import { Assembler } from "../../assembler/polyasm";
import { Cpu6502Handler } from "../../cpu/cpu6502.class";
import { MockFileHandler } from "../mockfilehandler.class";

const assemble = (source: string) => {
	const asm = new Assembler(new Cpu6502Handler(), new MockFileHandler());
	asm.assemble(source);
	return asm.link();
};

describe.each([
	["min", 2, 0x41],
	["max", 9, 0x43],
] as const)(".%s()", (fn, extreme, character) => {
	it("compares numbers supplied individually or in a single array", () => {
		expect(
			assemble(`
				values = [7, 2, 9]
				.db .${fn}(7, 2, 9), .${fn}(values), .${fn}(4)
				.db .${fn}("B", $41, "C"), .${fn}(["B", $41, "C"])
			`),
		).toEqual([extreme, extreme, 4, character, character]);
	});

	it("compares only the declared enum members", () => {
		expect(
			assemble(`
				.enum Bounds { high = 9, low = 2, mid = 7 }
				.namespace Bounds
					otherLow .equ 1
					otherHigh .equ 10
				.end namespace
				.db .${fn}(bounds), .${fn}(Bounds::low, Bounds::high)
				.macro emit value
					.db .${fn}(value)
				.end
				emit Bounds
			`),
		).toEqual([extreme, extreme, extreme]);
	});

	it("accepts a macro's rest parameter as its array", () => {
		expect(
			assemble(`
				.macro emit ...values
					.db .${fn}(values)
				.end
				emit 7, 2, 9
			`),
		).toEqual([extreme]);
	});

	it("defers a forward reference in an array", () => {
		expect(assemble(`.db .${fn}([7, later, 9])\nlater .equ 2`)).toEqual([extreme]);
	});

	it("rejects empty or nonnumeric inputs and collections among several arguments", () => {
		const name = fn.toUpperCase();
		expect(() => assemble(`.db .${fn}()`)).toThrow(`Function '${name}' expects`);
		expect(() => assemble(`.db .${fn}([])`)).toThrow(`.${name}() requires a non-empty array or enum.`);
		expect(() => assemble(`.enum Empty {}\n.db .${fn}(Empty)`)).toThrow(`.${name}() requires a non-empty array or enum.`);
		for (const args of ['1, "text"', '[1, "text"]', "[[1]]", "[1], 2", "1, [2]"]) {
			expect(() => assemble(`.db .${fn}(${args})`)).toThrow(`.${name}() requires numeric values.`);
		}
		expect(() => assemble(`.enum Bounds { low, high }\n.db .${fn}(1, Bounds)`)).toThrow("Undefined symbol 'BOUNDS'.");
	});
});
