import { describe, expect, it } from "vitest";
import { Assembler } from "../assembler/polyasm";
import { Cpu6502Handler } from "../cpu/cpu6502.class";
import { Cpu6809Handler } from "../cpu/cpu6809.class";
import { Cpu65816Handler } from "../cpu/cpu65816.class";
import { Logger } from "../helpers/logger.class";
import { MemorySink } from "../helpers/memorysink.class";
import { MockFileHandler } from "./mockfilehandler.class";

/** A relocator (RELOC) assembled first, and the CODE it moves, which grows after it: 4 bytes. */
const SEGMENTS = `
	.segment RELOC { start: $0800, size: 0 }
	.segment CODE { start: $2000, size: 0 }
`;
const CODE = `
	.segment CODE
	lda #1
	nop
	nop
`;

/** A relocatable segment of `size` bytes, as big as it takes: the 6502's address space is no limit to one. */
const BIG = (size: number) => `\n\t.segment BIG { reloc: true }\n\t.segment BIG\n\t.fill ${size}, 0\n`;

function assemble(source: string) {
	const assembler = new Assembler([new Cpu6502Handler(), new Cpu65816Handler(), new Cpu6809Handler()], new MockFileHandler(), {
		logger: new Logger({ sink: new MemorySink(), enabled: false }),
	});
	return assembler.assemble(source);
}

/** The bytes of RELOC, with the CODE written after it. */
const reloc = (source: string, code = CODE) => assemble(`${SEGMENTS}\n.segment RELOC\n${source}\n${code}`).find((s) => s.name === "RELOC")?.data;

describe(".sizeof()", () => {
	it("should give the size a segment ends up with, written before it", () => {
		expect(reloc(`.dw .sizeof(CODE)`)).toEqual([4, 0]);
	});

	it("should take the segment as a string too", () => {
		expect(reloc(`.dw .sizeof("CODE")`)).toEqual([4, 0]);
	});

	it("should take + n and - n, in any order", () => {
		expect(reloc(`.dw .sizeof(CODE) - 1, .sizeof(CODE) + 1, 2 + .sizeof(CODE)`)).toEqual([3, 0, 5, 0, 6, 0]);
	});

	it("should take one byte of it with <, > and ^", () => {
		expect(reloc(`.cpu 65816\n.db <.sizeof(BIG), >.sizeof(BIG), ^.sizeof(BIG)`, BIG(0x10203))).toEqual([0x03, 0x02, 0x01]);
	});

	it("should take one byte of it in an immediate", () => {
		expect(reloc(`lda #<.sizeof(CODE)\nldx #>.sizeof(CODE)`)).toEqual([0xa9, 4, 0xa2, 0]);
		expect(reloc(`ldy #<(.sizeof(CODE) - 1)`)).toEqual([0xa0, 3]);
	});

	it("should write a word in big-endian on a CPU that has it", () => {
		expect(reloc(`.cpu 6809\n.dw .sizeof(CODE)`)).toEqual([0, 4]);
	});

	it("should follow a segment that grows after it, even in another pass", () => {
		expect(reloc(`.dw .sizeof(CODE)`, `.segment CODE\n.fill $123, 0`)).toEqual([0x23, 0x01]);
	});

	it("should measure a segment defined further down", () => {
		const bytes = assemble(`
	.segment RELOC { start: $0800, size: 0 }
	.segment RELOC
	.dw .sizeof(CODE)
	.segment CODE { start: $2000, size: 0 }
	.segment CODE
	.db 1, 2, 3
`).find((s) => s.name === "RELOC")?.data;
		expect(bytes).toEqual([3, 0]);
	});

	it("should measure a fixed segment by its size", () => {
		expect(
			assemble(`.segment RELOC { start: $0800, size: 0 }\n.segment FIX { start: $4000, size: $100 }\n.segment RELOC\n.dw .sizeof(FIX)`)[0]?.data,
		).toEqual([0, 1]);
	});

	it("should not be a relocation: the linker script reads none", () => {
		const segments = assemble(`${SEGMENTS}\n.segment RELOC\n.dw .sizeof(CODE)${CODE}`);
		expect(segments.find((s) => s.name === "RELOC")?.relocs).toEqual([]);
	});

	describe("errors", () => {
		it("should say a segment doesn't exist", () => {
			expect(() => reloc(`.dw .sizeof(NOPE)`)).toThrow("Segment 'NOPE' not found.");
		});

		it("should say a size over the element it's written in doesn't fit", () => {
			expect(() => reloc(`.cpu 65816\n.dw .sizeof(BIG)`, BIG(0x10000))).toThrow(
				".sizeof(BIG) is $010000: it doesn't fit in the 2 bytes it's written in.",
			);
		});

		it("should say a size taken below zero doesn't fit", () => {
			expect(() => reloc(`.dw .sizeof(EMPTY) - 1`, `.segment EMPTY { start: $4000, size: 0 }`)).toThrow(
				".sizeof(EMPTY) - 1 is -1: it doesn't fit in the 2 bytes it's written in.",
			);
		});

		it("should want a byte of it in a .db", () => {
			expect(() => reloc(`.db .sizeof(CODE)`)).toThrow("sizeof(CODE) is a whole size: take one byte of it with <, > or ^.");
		});

		it("should refuse any other operation", () => {
			expect(() => reloc(`.dw .sizeof(CODE) * 2`)).toThrow(
				"Operator '*' can't take sizeof(CODE), a segment's size: it only takes + n, - n, and <, > or ^.",
			);
			expect(() => reloc(`.dw .sizeof(CODE) - .sizeof(CODE)`)).toThrow("a segment's size");
		});

		it("should not be a number where one is needed", () => {
			expect(() => reloc(`.fill .sizeof(CODE), 0`)).toThrow(
				"sizeof(CODE) is a segment's size: a size is only known when every source is assembled, and a number is needed here.",
			);
		});

		it("should refuse it as an address, absolute or not", () => {
			expect(() => reloc(`lda .sizeof(CODE)`)).toThrow(
				"LDA needs an address here, and sizeof(CODE) is a segment's size: only an immediate (#) takes one, or data.",
			);
			expect(() => reloc(`lda (.sizeof(CODE)),y`)).toThrow("a segment's size");
		});

		it("should refuse an immediate that is a whole size on one byte", () => {
			expect(() => reloc(`lda #.sizeof(CODE)`)).toThrow("an immediate is one byte, take one of the relocatable address with <, > or ^.");
		});
	});
});
