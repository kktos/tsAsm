import { describe, expect, it } from "vitest";
import { Assembler } from "../../assembler/polyasm";
import { Cpu6502Handler } from "../../cpu/cpu6502.class";
import { Cpu6809Handler } from "../../cpu/cpu6809.class";
import { Logger } from "../../helpers/logger.class";
import { MemorySink } from "../../helpers/memorysink.class";
import { MockFileHandler } from "../mockfilehandler.class";

const SPRITE = `
.struct Sprite
    x     .byte
    y     .byte
    tile  .word
    name  .res 8
.end
`;

function newAssembler(sink = new MemorySink()) {
	return new Assembler(new Cpu6502Handler(), new MockFileHandler(), {
		segments: [{ name: "CODE", start: 0x1000, size: 0, resizable: true }],
		logger: new Logger({ sink, enabled: false }),
	});
}

/** The bytes `source` assembles to, at $1000. */
function bytesOf(source: string): number[] {
	return newAssembler().assemble(source)[0]?.data ?? [];
}

/** What the logger got in pass 2: the listing, and what the `.log` lines write. */
function logsOf(source: string): string[] {
	const sink = new MemorySink();
	new Assembler(new Cpu6502Handler(), new MockFileHandler(), {
		segments: [{ name: "CODE", start: 0x1000, size: 0, resizable: true }],
		logger: new Logger({ sink, enabled: true }),
		log: { pass2Enabled: true },
	}).assemble(source);
	return sink.logs.map(String);
}

describe(".struct", () => {
	describe("a struct", () => {
		it("gives each field its offset, from the sizes of the fields before it, and its size", () => {
			const source = `
${SPRITE}
    .db Sprite.x, Sprite.y, Sprite.tile, Sprite.name, .size(Sprite)
`;
			expect(bytesOf(source)).toEqual([0, 1, 2, 4, 12]);
		});

		it("takes the data directives' aliases: .db, .dw, .dl, .long, .ds, .fill", () => {
			const source = `
.struct S
    a .db
    b .dw
    c .dl
    d .long
    e .ds 3
    f .fill 2
.end
    .db S.a, S.b, S.c, S.d, S.e, S.f, .size(S)
`;
			expect(bytesOf(source)).toEqual([0, 1, 3, 7, 11, 14, 16]);
		});

		it("takes a .res count from an expression known where the struct is", () => {
			const source = `
NAME_LEN = 6
.struct S
    name .res NAME_LEN + 2
    id   .byte
.end
    .db S.id, .size(S)
`;
			expect(bytesOf(source)).toEqual([8, 9]);
		});

		it("takes a field written as a label, with a colon", () => {
			const source = `
.struct S
    a: .byte
    b: .word
.end
    .db S.b, .size(S)
`;
			expect(bytesOf(source)).toEqual([1, 3]);
		});

		it("takes a block in braces", () => {
			const source = `
.struct S {
    a .byte
    b .word
}
    .db S.b, .size(S)
`;
			expect(bytesOf(source)).toEqual([1, 3]);
		});

		it("counts a field without a name in the size, as padding", () => {
			const source = `
.struct S
    a .byte
      .res 3
    b .byte
.end
    .db S.b, .size(S)
`;
			expect(bytesOf(source)).toEqual([4, 5]);
		});

		it("can have no field", () => {
			const source = `
.struct S
.end
    .db .size(S)
`;
			expect(bytesOf(source)).toEqual([0]);
		});

		it("keeps the fields' names as written: another case is another name", () => {
			const source = `
.struct S
    Tile .byte
.end
    lda #S.tile
`;
			expect(() => bytesOf(source)).toThrow("'tile' is not a field of struct S: its fields are Tile.");
		});

		it("can have a field named size: .size() is its size", () => {
			const source = `
.struct S
    a    .byte
    size .word
.end
    .db S.size, .size(S)
`;
			expect(bytesOf(source)).toEqual([1, 3]);
		});

		it("is an object of its fields' offsets", () => {
			const source = `
${SPRITE}
.log .json(Sprite)
.log .has(Sprite, "tile"), .has(Sprite, "size")
`;
			const logs = logsOf(source);
			expect(logs).toContain('{"x":0,"y":1,"tile":2,"name":4}');
			expect(logs).toContain("1\t0");
		});

		it("is written to the symbol file as an object", () => {
			const assembler = newAssembler();
			assembler.assemble(SPRITE);
			expect(assembler.symbolTable.getDict().global?.SPRITE).toBe('const object = {"x":0,"y":1,"tile":2,"name":4} ;:2:9');
		});

		it("is a symbol of its namespace", () => {
			const source = `
.namespace gfx
.struct S
    a .byte
    b .byte
.end
.end namespace
    .db gfx::S.b, .size(gfx::S)
`;
			expect(bytesOf(source)).toEqual([1, 2]);
		});

		it("is a symbol of its .proc, unknown outside", () => {
			const source = `
.proc init
.struct S
    a .byte
    b .byte
.end
    lda #S.b
.end
    lda #S.b
`;
			expect(() => bytesOf(source)).toThrow("Undefined symbol 'S'.");
		});
	});

	describe("errors in a struct", () => {
		it.each([
			[".struct\n    a .byte\n.end", "A struct needs a name."],
			['.struct S "x"\n.end', `Unexpected '"x"' after the struct's name.`],
			[".struct S\n    a .byte\n    a .word\n.end", "Field 'a' is defined twice in struct S."],
			[".struct S\n    .word 3\n.end", "A default value needs a named struct field."],
			[".struct S\n    a .byte 256\n.end", "Field 'a' of S: 256 doesn't fit in a byte"],
			[".struct S\n    a .word later\n.end\nlater:", "Undefined symbol 'LATER'."],
			[".struct S\n    a\n.end", "The field 'a' has no size: a field is .byte, .word, .long or .res <count>."],
			[".struct S\n    a .org $1000\n.end", ".org can't be in a struct: a field is .byte, .word, .long or .res <count>."],
			['.struct S\n    a .text "ab"\n.end', ".text can't be in a struct: a field is .byte, .word, .long or .res <count>."],
			[".struct S\n    a .res\n.end", ".res in a struct needs a count of bytes."],
			[".struct S\n    .res 2, $FF\n.end", "A default value needs a named struct field."],
			[".struct S\n    a .res 2,\n.end", "Missing the default value of field 'a'."],
			[".struct S\n    a .res 2, [1, 2, 3]\n.end", "Field 'a' of S: 3 bytes don't fit in its 2."],
			[".struct S\n    a .res 2, 256\n.end", "Field 'a' of S: 256 doesn't fit in a byte"],
			[".struct S\n    a .res 2, [256]\n.end", "Field 'a' of S: 256 doesn't fit in a byte"],
			[".struct S\n    a .res -1\n.end", ".res count: -1 isn't a whole number of bytes (0 or more)."],
			[".struct S\n    a .res N\n.end\nN = 2", "Undefined symbol 'N'."],
			[".struct S\n    a .byte\n.end\n.struct S\n    a .byte\n.end", "Symbol 'S' redefined."],
		])("%s", (source, message) => {
			expect(() => bytesOf(source)).toThrow(message);
		});

		it("is located at the field", () => {
			const source = `
.struct S
    a .byte
    b .word $10000
.end
`;
			expect(() => bytesOf(source)).toThrow(expect.objectContaining({ location: expect.objectContaining({ line: 4, column: 13 }) }));
		});
	});

	describe("field defaults", () => {
		it("defaults reserved fields to a byte sequence or a repeated byte", () => {
			const source = `
.const initial = "OK"
.struct S
    title .res .min(3, 5), initial
    table .ds 3, [1, 2]
    flags .fill 2, $ff
          .res 1
.end
p: .res S
q: .res S { title: "X", flags: [] }, $ee
r: .res S, $dd
`;
			expect(bytesOf(source)).toEqual([
				0x4f, 0x4b, 0, 1, 2, 0, 0xff, 0xff, 0, 0x58, 0xee, 0xee, 1, 2, 0xee, 0xee, 0xee, 0xee, 0x4f, 0x4b, 0xdd, 1, 2, 0xdd, 0xff, 0xff, 0xdd,
			]);
		});

		it("uses explicit values first, then defaults, then the filler", () => {
			const source = `
.const initial = 10
.struct S
    x .byte initial
    w .word $1234
    l .long $12345678
    a .db "A"
    b .dw 0
    c .dl -1
      .res 1
    other .byte
.end
p: .res S
q: .ds S { x: 0 }, $ff
r: .fill S {}, $ee
`;
			const defaults = [10, 0x34, 0x12, 0x78, 0x56, 0x34, 0x12, 0x41, 0, 0, 255, 255, 255, 255];
			expect(bytesOf(source)).toEqual([...defaults, 0, 0, 0, ...defaults.slice(1), 0xff, 0xff, ...defaults, 0xee, 0xee]);
		});

		it("resolves defaults in the declaration's scope and encodes them in the CPU's byte order", () => {
			const assembler = new Assembler(new Cpu6809Handler(), new MockFileHandler(), {
				segments: [{ name: "CODE", start: 0x1000, size: 0, resizable: true }],
				logger: new Logger({ sink: new MemorySink(), enabled: false }),
			});
			const source = `
.namespace data
    .const initial = $1234
    .struct S
        w .word initial
    .end
.end namespace
.const initial = $5678
p: .res data::S
`;
			expect(assembler.assemble(source)[0]?.data).toEqual([0x12, 0x34]);
		});

		it("adds a fixup for each use of a relocatable default and skips overridden defaults", () => {
			const assembler = new Assembler(new Cpu6502Handler(), new MockFileHandler(), { logger: new Logger({ sink: new MemorySink(), enabled: false }) });
			const segments = assembler.assemble(`
.segment CODE { reloc: true }
.segment CODE
    nop
target: nop
.struct S
    p .word target
.end
    .res S
    .res S { p: 0 }
    .res S
`);
			expect(segments[0]).toMatchObject({
				data: [0xea, 0xea, 1, 0, 0, 0, 1, 0],
				relocs: [
					{ offset: 2, size: 2, shift: 0, segment: "CODE", targetOffset: 1 },
					{ offset: 6, size: 2, shift: 0, segment: "CODE", targetOffset: 1 },
				],
			});
		});
	});

	describe("an instance", () => {
		it("from .res: reserves the struct's size, its label the address of its fields", () => {
			const source = `
${SPRITE}
    jmp start
player: .res Sprite
start:
    lda player
    lda player.tile, x
    lda player.name + 1
    ldy #.size(player)
`;
			expect(bytesOf(source)).toEqual([
				0x4c,
				0x0f,
				0x10, // jmp start
				...Array.from({ length: 12 }, () => 0), // player at $1003
				0xad,
				0x03,
				0x10, // lda player
				0xbd,
				0x05,
				0x10, // lda player.tile, x
				0xad,
				0x08,
				0x10, // lda player.name + 1
				0xa0,
				0x0c, // ldy #.size(player)
			]);
		});

		it("from .res, a label without a colon, and a filler", () => {
			const source = `
.struct S
    a .byte
    b .byte
.end
p   .res S, $FF
    lda #<p.b
`;
			expect(bytesOf(source)).toEqual([0xff, 0xff, 0xa9, 0x01]);
		});

		it("from .res, used before it's defined", () => {
			const source = `
.struct S
    a .byte
    b .byte
.end
    lda p.b
    ldy #.size(p)
p:  .res S
`;
			expect(bytesOf(source)).toEqual([0xad, 0x06, 0x10, 0xa0, 0x02, 0x00, 0x00]);
		});

		it("from .res without a label: only the bytes", () => {
			const source = `
.struct S
    a .word
.end
    .res S
`;
			expect(bytesOf(source)).toEqual([0, 0]);
		});

		it("from = … as, .equ … as, .let … as: an address, no bytes", () => {
			const source = `
.struct S
    a .byte
    b .byte
.end
p = $80 as S
q .equ $0300 as S
.let r = $90 as S
    lda p.b
    lda q.b
    lda r.b
    ldy #.size(q)
`;
			expect(bytesOf(source)).toEqual([0xa5, 0x81, 0xad, 0x01, 0x03, 0xa5, 0x91, 0xa0, 0x02]);
		});

		it("from as, used before it's defined", () => {
			const source = `
.struct S
    a .byte
    b .byte
.end
    lda p.b
p = $0300 as S
`;
			expect(bytesOf(source)).toEqual([0xad, 0x01, 0x03]);
		});

		it("of a struct in a namespace", () => {
			const source = `
.namespace gfx
.struct S
    a .byte
    b .byte
.end
.end namespace
p = $80 as gfx::S
    lda p.b
`;
			expect(bytesOf(source)).toEqual([0xa5, 0x81]);
		});

		it("given to a macro: its parameter is an instance too", () => {
			const source = `
.struct S
    a .byte
    b .byte
.end
.macro clear spr
    sta spr.b
.end
p = $80 as S
    clear p
`;
			expect(bytesOf(source)).toEqual([0x85, 0x81]);
		});

		it("in a relocatable segment: a relocatable address", () => {
			const assembler = new Assembler(new Cpu6502Handler(), new MockFileHandler(), { logger: new Logger({ sink: new MemorySink(), enabled: false }) });
			assembler.assemble(`
.segment CODE { reloc: true }
.segment CODE
.struct S
    a .byte
    b .byte
.end
    nop
p:  .res S
field = p.b
`);
			expect(assembler.symbolTable.getDict().global?.FIELD).toMatch(/^var reloc = CODE\+\$0002 ;/);
		});

		it("is no instance once assigned without as", () => {
			const source = `
.struct S
    a .byte
.end
p = $80 as S
p = $90
    lda p.a
`;
			expect(() => bytesOf(source)).toThrow("Invalid property access on a non-object value.");
		});
	});

	describe("nested structs", () => {
		it("keeps nested offsets and sizes through struct and array fields", () => {
			expect(
				bytesOf(`
.struct Point
    x .byte
    y .word
.end
.struct Player
    flags .byte
    pos .res Point
    trail .ds Point[2]
.end
hero = $0300 as Player
    lda hero.pos.y
    lda hero.trail[1].y
    .byte Player.pos, Player.pos.y, Player.trail[1].y
    .byte .size(hero.pos), .size(hero.trail), .size(hero.trail[1]), .size(Player)
`),
			).toEqual([0xad, 2, 3, 0xad, 8, 3, 1, 2, 8, 3, 6, 3, 10]);
		});

		it("applies defaults at each depth and fills padding", () => {
			expect(
				bytesOf(`
.struct Point
    x .byte 7
    y .res 2, [8]
.end
.struct Player
    flags .byte
    pos .res Point
    trail .fill Point[2]
    .res Point
.end
.struct State
    player .res Player
.end
game: .res State, $ff
    .byte State.player.trail[1].y
`),
			).toEqual([255, 7, 8, 255, 7, 8, 255, 7, 8, 255, 255, 255, 255, 8]);
		});

		it("records relocations in nested defaults and field addresses", () => {
			const assembler = new Assembler(new Cpu6502Handler(), new MockFileHandler(), { logger: new Logger({ sink: new MemorySink(), enabled: false }) });
			const segments = assembler.assemble(`
.segment CODE { reloc: true }
.segment CODE
    nop
target: nop
.struct Inner
    ptr .word target
.end
.struct Outer
    flag .byte
    members .res Inner[2]
.end
record: .res Outer
    .word record.members[1].ptr
`);
			expect(segments[0]).toMatchObject({
				data: [0xea, 0xea, 0, 1, 0, 1, 0, 5, 0],
				relocs: [
					{ offset: 3, size: 2, segment: "CODE", targetOffset: 1 },
					{ offset: 5, size: 2, segment: "CODE", targetOffset: 1 },
					{ offset: 7, size: 2, segment: "CODE", targetOffset: 5 },
				],
			});
		});

		it("checks the bounds of an embedded array", () => {
			expect(() =>
				bytesOf(`${SPRITE}
.struct Party
    sprites .res Sprite[2]
.end
team: .res Party
    lda team.sprites[2].x
`),
			).toThrow("Struct array index 2 out of bounds");
		});

		it("rejects initializers on nested fields", () => {
			expect(() =>
				bytesOf(`${SPRITE}
.struct Party
    sprite .res Sprite
.end
team: .res Party { sprite: 1 }
`),
			).toThrow(/Nested struct field/);
		});
	});

	describe("nested initializers", () => {
		const types = `
.struct Point
    x .byte 10
    y .byte 20
    tag .res 3, "OK"
      .res 1
.end
.struct Player
    flags .byte 1
    pos .res Point
    home .res Point
.end
.struct Game
    active .byte
    hero .res Player
    trailer .byte
.end
`;

		it.each(["res", "ds", "fill"])("writes partial and empty nested initializers with .%s", (directive) => {
			expect(
				bytesOf(`${types}
.if 1 {
    state: .${directive} Game {
        active: 3,
        hero: {
            pos: {
                x: .min(30, 40),
                tag: [65, 66],
            },
            home: {},
        },
        trailer: 4,
    }, $fe
}
`),
			).toEqual([3, 1, 30, 20, 65, 66, 0xfe, 0xfe, 10, 20, 79, 75, 0xfe, 0xfe, 4]);
		});

		it("records fixups at nested offsets and skips overridden defaults", () => {
			const assembler = new Assembler(new Cpu6502Handler(), new MockFileHandler(), { logger: new Logger({ sink: new MemorySink(), enabled: false }) });
			const segments = assembler.assemble(`
.segment CODE { reloc: true }
.segment CODE
    nop
target: nop
.struct Inner
    ptr .word target
    next .word target
.end
.struct Outer
    flags .byte
    inner .res Inner
.end
outerData: .res Outer { inner: { ptr: later } }
later: nop
`);
			expect(segments[0]).toMatchObject({
				data: [0xea, 0xea, 0, 7, 0, 1, 0, 0xea],
				relocs: [
					{ offset: 3, size: 2, segment: "CODE", targetOffset: 7 },
					{ offset: 5, size: 2, segment: "CODE", targetOffset: 1 },
				],
			});
		});

		it.each([
			["hero: { pos: { x: 1, x: 2 } }", "Field 'x' is given twice."],
			["hero: { pos: { z: 1 } }", "'z' is not a field of struct Point"],
			["hero: { pos: { x: 1 } y: 2 }", "Unexpected 'y' after the nested field's values."],
			["hero: { pos: { x: 1 }", "Missing '}' after the struct's field values."],
		])("rejects malformed or invalid nested values (%s)", (values, message) => {
			expect(() => bytesOf(`${types}\nstate: .res Game { ${values} }`)).toThrow(message);
		});
	});

	describe("arrays of structs", () => {
		it("reserves each element, repeats defaults and resolves forward element references", () => {
			expect(
				bytesOf(`
.struct S
    x .byte 7
    y .word
.end
    lda sprites[1].y
sprites: .res S[1 + 1], $ff
    .byte .size(sprites), .size(sprites[1]), <sprites[1]
`),
			).toEqual([0xad, 7, 0x10, 7, 255, 255, 7, 255, 255, 6, 3, 6]);
		});

		it("types fixed and relocatable addresses, including macro arguments", () => {
			const assembler = new Assembler(new Cpu6502Handler(), new MockFileHandler(), { logger: new Logger({ sink: new MemorySink(), enabled: false }) });
			const segments = assembler.assemble(`
.segment CODE { reloc: true }
.segment CODE
.struct S
    x .byte
    ptr .word
.end
target = $80 as S[2]
other .equ $0300 as S[2]
.let third = $0400 as S[2]
.macro read items
    lda items[1].ptr
.end
    read target
    lda other[1].ptr
    lda third[1].ptr
sprites: .ds S[2]
    .word sprites[1].ptr
`);
			expect(segments[0]).toMatchObject({
				data: [0xa5, 0x84, 0xad, 4, 3, 0xad, 4, 4, 0, 0, 0, 0, 0, 0, 12, 0],
				relocs: [{ offset: 14, size: 2, segment: "CODE", targetOffset: 12 }],
			});
		});

		it("records a relocation for each element's default", () => {
			const assembler = new Assembler(new Cpu6502Handler(), new MockFileHandler(), { logger: new Logger({ sink: new MemorySink(), enabled: false }) });
			const segments = assembler.assemble(`
.segment CODE { reloc: true }
.segment CODE
    nop
target: nop
.struct S
    ptr .word target
    pad .res 1
.end
sprites: .fill S[2], $fe
`);
			expect(segments[0]).toMatchObject({
				data: [0xea, 0xea, 1, 0, 0xfe, 1, 0, 0xfe],
				relocs: [
					{ offset: 2, size: 2, segment: "CODE", targetOffset: 1 },
					{ offset: 5, size: 2, segment: "CODE", targetOffset: 1 },
				],
			});
		});

		it("allows an empty array and preserves element types passed to a macro", () => {
			expect(
				bytesOf(`${SPRITE}
empty: .fill Sprite[0]
items = $80 as Sprite[2]
.macro read item
    lda item.tile
    .byte .size(item)
.end
    read items[1]
    .byte .size(empty)
`),
			).toEqual([0xa5, 0x8e, 12, 0]);
		});

		it.each(["-1", "3 / 2", '"A"', "later"])("rejects an invalid array length %s", (length) => {
			expect(() => bytesOf(`${SPRITE}\np: .res Sprite[${length}]\nlater = 2`)).toThrow(/Struct array length/);
		});

		describe("per-element initializers", () => {
			const types = `
.struct Point
    x .byte 10
    y .byte 20
    tag .res 2, "OK"
        .res 1
.end
`;

			it.each(["res", "ds", "fill"])("initializes array elements by position with .%s", (directive) => {
				expect(
					bytesOf(`${types}
items: .${directive} Point[4] {
    { x: .min(3, 5), tag: [65] },
    {},
    { y: 30 },
}, $fe
    .byte .size(items), .size(items[2]), items[2].y - items
`),
				).toEqual([3, 20, 65, 0xfe, 0xfe, 10, 20, 79, 75, 0xfe, 10, 30, 79, 75, 0xfe, 10, 20, 79, 75, 0xfe, 20, 5, 11]);
			});

			it("initializes embedded arrays at multiple depths", () => {
				expect(
					bytesOf(`${types}
.struct Trail
    flag .byte 7
    points .res Point[2]
.end
.struct Game
    trails .res Trail[2]
    endFlag .byte 8
.end
record: .res Game { trails: { {}, { points: { { x: 42 } } } } }, $fd
`),
				).toEqual([7, 10, 20, 79, 75, 0xfd, 10, 20, 79, 75, 0xfd, 7, 42, 20, 79, 75, 0xfd, 10, 20, 79, 75, 0xfd, 8]);
			});

			it("writes relocations for explicit and default fields at the correct element offsets", () => {
				const assembler = new Assembler(new Cpu6502Handler(), new MockFileHandler(), {
					logger: new Logger({ sink: new MemorySink(), enabled: false }),
				});
				const segments = assembler.assemble(`
.segment CODE { reloc: true }
.segment CODE
    nop
target: nop
.struct Entry
    ptr .word target
.end
items: .res Entry[4] { { ptr: 0 }, {}, { ptr: later } }
later: nop
`);
				expect(segments[0]).toMatchObject({
					data: [0xea, 0xea, 0, 0, 1, 0, 10, 0, 1, 0, 0xea],
					relocs: [
						{ offset: 4, size: 2, segment: "CODE", targetOffset: 1 },
						{ offset: 6, size: 2, segment: "CODE", targetOffset: 10 },
						{ offset: 8, size: 2, segment: "CODE", targetOffset: 1 },
					],
				});
			});

			it("accepts an empty initializer for a zero-length array", () => {
				expect(bytesOf(`${types}\nitems: .res Point[0] {}\n    .byte .size(items)`)).toEqual([0]);
			});

			it.each([
				[2, "x: 1", "Struct array element 0 needs its values in { }."],
				[2, "{},, {}", "Missing a struct array element before ','."],
				[2, "{} { x: 1 }", "Unexpected '{' after the array element's values."],
				[1, "{}, {}", "Too many initializers for a struct array of length 1."],
				[0, "{}", "Too many initializers for a struct array of length 0."],
				[2, "{ z: 1 }", "'z' is not a field of struct Point"],
				[2, "{ x: 1, x: 2 }", "Field 'x' is given twice."],
			])("rejects invalid initializers for Point[%s] { %s }", (length, values, message) => {
				expect(() => bytesOf(`${types}\nitems: .res Point[${length}] { ${values} }`)).toThrow(message);
			});
		});

		it.each(["-1", "2", "3 / 2", '"A"'])("rejects an invalid array index %s", (index) => {
			expect(() => bytesOf(`${SPRITE}\np: .res Sprite[2]\n    lda p[${index}].tile`)).toThrow(/Struct array index/);
		});
	});

	describe("errors on an instance", () => {
		it.each([
			[`${SPRITE}\np = $80 as Sprite\n    lda p.color`, "'color' is not a field of struct Sprite: its fields are x, y, tile, name."],
			["x = 1\np = $80 as x", "'x' is not a struct."],
			["p = $80 as S", "Undefined symbol 'S'."],
			[`${SPRITE}\np = "ab" as Sprite`, `An instance of Sprite is an address: "ab" isn't one.`],
			[`${SPRITE}\np = as Sprite`, "Missing the address before 'as'."],
			[`${SPRITE}\n* = $1000 as Sprite`, "The PC is an address, not an instance of a struct: '* =' takes no 'as'."],
			["x = 1\n    lda #.size(x)", ".SIZE() takes a struct, a struct instance, or an enum name. 'X' does not name one."],
			["    lda #.size(5)", ".SIZE() takes a struct, a struct instance, or an enum name."],
			["    lda #.size(nope)", "Undefined symbol 'NOPE'."],
		])("%s", (source, message) => {
			expect(() => bytesOf(source)).toThrow(message);
		});
	});

	describe("an instance's values", () => {
		it("writes each field's value at its offset, the filler, 0, in the others", () => {
			const source = `
${SPRITE}
player: .res Sprite { x: 10, tile: $1234 }
`;
			expect(bytesOf(source)).toEqual([10, 0, 0x34, 0x12, 0, 0, 0, 0, 0, 0, 0, 0]);
		});

		it("takes a filler after the values, for the fields not given and the padding", () => {
			const source = `
.struct S
    a .byte
      .res 1
    b .byte
    c .byte
.end
p:  .res S { b: 2 }, $FF
`;
			expect(bytesOf(source)).toEqual([0xff, 0xff, 2, 0xff]);
		});

		it("takes a string or an array of bytes for a .res field, the filler after it", () => {
			const source = `
${SPRITE}
hero: .res Sprite { name: "HERO" }, $EE
foe:  .res Sprite { name: [1, 2, 3] }
`;
			const hero = [0xee, 0xee, 0xee, 0xee, 0x48, 0x45, 0x52, 0x4f, 0xee, 0xee, 0xee, 0xee];
			const foe = [0, 0, 0, 0, 1, 2, 3, 0, 0, 0, 0, 0];
			expect(bytesOf(source)).toEqual([...hero, ...foe]);
		});

		it("takes a one-character string for a number field, its code", () => {
			expect(bytesOf(`${SPRITE}\np: .res Sprite { y: "A" }`).slice(0, 2)).toEqual([0, 0x41]);
		});

		it("takes an empty { }: no value", () => {
			expect(bytesOf(`${SPRITE}\np: .res Sprite {}, $FF`)).toEqual(Array.from({ length: 12 }, () => 0xff));
		});

		it("takes a label defined after it, and the instance's own", () => {
			const source = `
.struct Link
    self .word
    next .word
.end
head: .res Link { self: head, next: later }
later:
`;
			expect(bytesOf(source)).toEqual([0x00, 0x10, 0x04, 0x10]);
		});

		it("keeps its label an instance", () => {
			const source = `
${SPRITE}
player: .res Sprite { x: 1 }
    lda player.tile
`;
			expect(bytesOf(source).slice(12)).toEqual([0xad, 0x02, 0x10]);
		});

		it("is taken by .ds and .fill too", () => {
			const source = `
.struct S
    a .byte
.end
p:  .ds S { a: 1 }
q:  .fill S { a: 2 }
`;
			expect(bytesOf(source)).toEqual([1, 2]);
		});

		it("takes a macro's parameter", () => {
			const source = `
.struct S
    a .byte
    b .word
.end
.macro sprite at
    .res S { b: at }
.end
    sprite $1234
`;
			expect(bytesOf(source)).toEqual([0, 0x34, 0x12]);
		});

		it("writes a number in the CPU's byte order: big-endian on the 6809", () => {
			const assembler = new Assembler(new Cpu6809Handler(), new MockFileHandler(), {
				segments: [{ name: "CODE", start: 0x1000, size: 0, resizable: true }],
				logger: new Logger({ sink: new MemorySink(), enabled: false }),
			});
			const source = `
.struct S
    w .word
    l .long
.end
p:  .res S { w: $1234, l: $12345678 }
`;
			expect(assembler.assemble(source)[0]?.data).toEqual([0x12, 0x34, 0x12, 0x34, 0x56, 0x78]);
		});

		it("records a fixup for a relocatable address, as .dw does", () => {
			const assembler = new Assembler(new Cpu6502Handler(), new MockFileHandler(), { logger: new Logger({ sink: new MemorySink(), enabled: false }) });
			const segments = assembler.assemble(`
.segment CODE { reloc: true }
.segment CODE
.struct S
    lo  .byte
    ptr .word
.end
    nop
p:  .res S { ptr: p, lo: <p }
`);
			expect(segments[0]).toMatchObject({
				data: [0xea, 0x01, 0x01, 0x00],
				relocs: [
					{ offset: 2, size: 2, shift: 0, segment: "CODE", targetOffset: 1 },
					{ offset: 1, size: 1, shift: 0, segment: "CODE", targetOffset: 1 },
				],
			});
		});
	});

	describe("multiline initializers", () => {
		it.each(["res", "ds", "fill"])("reads expressions, arrays, comments and the fill byte with .%s", (directive) => {
			const source = `
${SPRITE}
.if 1 {
    p: .${directive} Sprite {
        x: 1 +
           2,

        ; The array can also span lines.
        name: [
            4,
            5
        ],
    }, $ff }
    .byte Sprite.name
`;
			expect(bytesOf(source)).toEqual([3, 0xff, 0xff, 0xff, 4, 5, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 4]);
		});

		it("accepts a trailing comma on a single line too", () => {
			expect(bytesOf(`${SPRITE}\np: .res Sprite { x: 1, }`)).toEqual([1, ...Array(11).fill(0)]);
		});

		it("requires commas between fields", () => {
			expect(() => bytesOf(`${SPRITE}\np: .res Sprite {\n    x: 1\n    y: 2\n}`)).toThrow(/Invalid expression format/);
		});
	});

	describe("errors in an instance's values", () => {
		it.each([
			[`${SPRITE}\np: .res Sprite { X: 5 }`, "'X' is not a field of struct Sprite: its fields are x, y, tile, name."],
			[`${SPRITE}\np: .res Sprite { x: 5, x: 6 }`, "Field 'x' is given twice."],
			[`${SPRITE}\np: .res Sprite { x: 256 }`, "Field 'x' of Sprite: 256 doesn't fit in a byte (-128..255)."],
			[`${SPRITE}\np: .res Sprite { tile: $10000 }`, "Field 'tile' of Sprite: 65536 doesn't fit in 2 bytes (-32768..65535)."],
			[`${SPRITE}\np: .res Sprite { x: "AB" }`, "AB"],
			[`${SPRITE}\np: .res Sprite { name: "TOO LONG!" }`, "Field 'name' of Sprite: 9 bytes don't fit in its 8."],
			[`${SPRITE}\np: .res Sprite { name: 5 }`, "Field 'name' of Sprite: it is 8 bytes, given by a string or an array of bytes: 5 is neither."],
			[`${SPRITE}\np: .res Sprite { name: [1, 256] }`, "Field 'name' of Sprite: 256 doesn't fit in a byte (-128..255)."],
			[`${SPRITE}\np: .res Sprite { x 1 }`, "Expected a field's name and a colon, as 'x: 10', at 'x'."],
			[`${SPRITE}\np: .res Sprite { x: }`, "Missing the value of field 'x'."],
			[`${SPRITE}\np: .res Sprite { , x: 1 }`, "Missing a field's value before ','."],
			[`${SPRITE}\np: .res Sprite { x: 1,, }`, "Missing a field's value before ','."],
			[`${SPRITE}\np: .res Sprite, $FF { x: 1 }`, "The fields' values come before the filler: .RES <struct> { … }, <filler>."],
			[`${SPRITE}\np: .res Sprite { x: 1 } $FF`, "Unexpected '$FF' after the fields' values."],
			[`${SPRITE}\np: .res Sprite { x: 1 }, $FF { }`, "Unexpected '{' after the filler."],
			[`${SPRITE}\np: .res Sprite { x: { } }`, "Unexpected '{' in the fields' values."],
			[`${SPRITE}\np: .res Sprite {\n    x: 1\n`, "Missing '}' after the struct's field values."],
			[`${SPRITE}\np: .res Sprite {\n    x: 1,\n} $FF`, "Unexpected '$FF' after the fields' values."],
			[`p: .res 4 { x: 1 }`, "Values in { } are a struct's fields: .RES 4 reserves no struct."],
			[
				`${SPRITE}\np = $300 as Sprite { x: 1 }`,
				"An instance made with 'as' has no bytes: its fields take no values. .res Sprite { … } reserves them, with their values.",
			],
			[`${SPRITE}\np .equ $300 as Sprite { x: 1 }`, "An instance made with 'as' has no bytes: its fields take no values."],
			[`${SPRITE}\n.let p = $300 as Sprite { x: 1 }`, "An instance made with 'as' has no bytes: its fields take no values."],
		])("%s", (source, message) => {
			expect(() => bytesOf(source)).toThrow(message);
		});

		it("is located at the field", () => {
			const source = `
${SPRITE}
p: .res Sprite { x: 1, X: 2 }
`;
			expect(() => bytesOf(source)).toThrow(expect.objectContaining({ location: expect.objectContaining({ line: 10, column: 24 }) }));
		});

		it("is located at the value", () => {
			const source = `
${SPRITE}
p: .res Sprite { x: 1, y: 256 }
`;
			expect(() => bytesOf(source)).toThrow(expect.objectContaining({ location: expect.objectContaining({ line: 10, column: 27 }) }));
		});
	});
});

describe(".union", () => {
	const types = `
.union Value
    lo .byte
    word .word
    raw .res 3
        .res 4
.end
`;

	it("overlays fields and sizes the union to its largest reservation", () => {
		expect(
			bytesOf(`${types}
view = $80 as Value
entry: .res Value, $ff
    lda view.word
    .byte Value.lo, Value.word, Value.raw, .size(Value), .size(entry)
    .word entry.lo, entry.word
`),
		).toEqual([255, 255, 255, 255, 0xa5, 0x80, 0, 0, 0, 4, 4, 0, 0x10, 0, 0x10]);
	});

	it("writes just the selected member and fills the remaining bytes", () => {
		expect(
			bytesOf(`${types}
    .res Value { word: $1234 }, $ff
    .ds Value { raw: [2, 3] }, $ee
    .fill Value {}, $dd
`),
		).toEqual([0x34, 0x12, 0xff, 0xff, 2, 3, 0xee, 0xee, 0xdd, 0xdd, 0xdd, 0xdd]);
	});

	it("accepts a braced named union in a keyword block", () => {
		expect(
			bytesOf(`
.if 1
    .union Value
    {
        word .word
        lo .byte
    }
    .res Value { lo: 7 }, $ff
.end
`),
		).toEqual([7, 0xff]);
	});

	it("embeds unions and applies embedded member defaults when selected", () => {
		expect(
			bytesOf(`
.struct Point
    x .byte 1
    y .byte 2
.end
.union Choice {
    point .res Point
    address .long
}
.struct Item
    tag .byte 9
    value .res Choice
    tail .byte 8
.end
    .res Item { value: { point: { y: 7 } } }, $ff
    .res Item, $ee
    .byte Item.value.point.y, Item.tail
`),
		).toEqual([9, 1, 7, 0xff, 0xff, 8, 9, 0xee, 0xee, 0xee, 0xee, 8, 2, 5]);
	});

	it("gives each array element its own member selection", () => {
		expect(
			bytesOf(`${types}
items: .res Value[3] { { lo: 7 }, {}, { word: $1234 } }, $ff
    .byte .size(items), items[2].word - items
`),
		).toEqual([7, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x34, 0x12, 0xff, 0xff, 12, 8]);
	});

	it("records one fixup at the selected member's offset", () => {
		const segments = newAssembler().assemble(`${types}
.segment RELOC { reloc: true }
.segment RELOC
    nop
entry: .res Value { word: later }, $ff
later: nop
`);
		expect(segments.find((segment) => segment.name === "RELOC")).toMatchObject({
			data: [0xea, 5, 0, 0xff, 0xff, 0xea],
			relocs: [{ offset: 1, size: 2, segment: "RELOC", targetOffset: 5 }],
		});
	});

	it.each([
		["lo: 1, word: 2", "A union initializer can select only one member."],
		["lo: 1, lo: 2", "Field 'lo' is given twice."],
		["other: 1", "'other' is not a field of union Value"],
	])("rejects invalid union initializers (%s)", (values, message) => {
		expect(() => bytesOf(`${types}\n    .res Value { ${values} }`)).toThrow(message);
	});

	it.each(["lo .byte 1", "raw .res 2, 1"])("rejects a default declared on a union member (%s)", (field) => {
		expect(() => bytesOf(`.union Value\n    ${field}\n.end`)).toThrow("A union member cannot declare a default value.");
	});

	it("rejects duplicate union member names", () => {
		expect(() => bytesOf(".union Value\n    lo .byte\n    lo .word\n.end")).toThrow("Field 'lo' is defined twice in union Value.");
	});
});

describe("inline .union", () => {
	const packet = `
.struct Packet {
    kind .byte 1
    .union {
        word .word
        lo .byte
    }
    tail .byte 2
}
`;

	it("exposes overlapping members directly and advances past the largest", () => {
		expect(
			bytesOf(`${packet}
pkt: .res Packet { lo: $56 }, $ff
    .byte Packet.word, Packet.lo, Packet.tail, .size(Packet)
    .word pkt.word, pkt.lo
`),
		).toEqual([1, 0x56, 0xff, 2, 1, 1, 3, 4, 1, 0x10, 1, 0x10]);
	});

	it("selects one member independently in each inline union", () => {
		expect(
			bytesOf(`
.struct Mixed
    .union { a .byte }
    .union
    {
        b .word
        c .byte
    }
.end
    .res Mixed { a: 1, c: 2 }, $ff
`),
		).toEqual([1, 2, 0xff]);
	});

	it("keeps unselected embedded members at the filler", () => {
		expect(
			bytesOf(`
.struct Point
    x .byte 10
.end
.struct Shape
    .union {
        point .res Point
        raw .word
    }
.end
    .res Shape, $fe
    .res Shape { point: {} }, $ff
`),
		).toEqual([0xfe, 0xfe, 10, 0xff]);
	});

	it("rejects selecting two different members in the same inline union", () => {
		expect(() => bytesOf(`${packet}\n    .res Packet { lo: 1, word: 2 }`)).toThrow("Only one member of an inline union can be initialized.");
	});

	it.each([
		[".union {\n    a .byte\n}", "A union needs a name."],
		[".union Outer {\n    .union { a .byte }\n}", "An inline union is only allowed in a struct."],
		[".struct S {\n    a .byte\n    .union { a .word }\n}", "Field 'a' is defined twice in struct S."],
		[".struct S\n    .union\n        a .byte\n.end", "An inline union needs a braced body."],
	])("rejects invalid inline unions (%s)", (source, message) => {
		expect(() => bytesOf(source)).toThrow(message);
	});
});
