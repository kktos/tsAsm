# Linker scripts

A linker script builds the output file from the segments the assembler produced: which segments go in, in what order, what goes between them, and how the file is padded.

The project file names the script:

```yaml
output:
    linker:
        script: rom.linker.asm
```

The script names the output file, with [`.OUTPUT`](#output): the project file's `output.object.path` is for a project without a script, and with both, the project file is an error.

A script is named `*.linker.asm`, as are the files it includes: the VS Code extension reads them as linker scripts, not as sources. The assembler doesn't look at the name.

Without a script, the segments are written directly to `output.object.path`, each at its address relative to the lowest one. With a script, the script decides, and the file is written once the script has run. The script runs after the assembly, and only when linking is on (`--link true`, the default).

- [Example](#example)
- [Source format](#source-format)
- [Output file](#output-file)
- [Writing data](#writing-data)
- [Sections](#sections)
- [Modules](#modules)
- [System variables](#system-variables)
- [Other directives](#other-directives)
- [Apple IIgs OMF output](#apple-iigs-omf-output)
- [Limitations](#limitations)

## Example

A 1 KB (1024 bytes) ROM, mapped at `$FC00-$FFFF`, in five segments:

- a 16-byte header at the start of the ROM (`$FC00`);
- `CODE` just after it, at `$FC10`;
- three data segments, `DATA1`, `DATA2` and `DATA3`, at `$FD00`, `$FD40` and `$FD80`;
- `VECTORS`, the 6 bytes of the 6502's vectors, at the very end (`$FFFA`).

The header holds the size of `CODE`, the total size of the data, and the entry point. A segment's size is known from the start, declared in the project file, so the script doesn't wait for the segments to be written: it adds up the sizes of the data segments first, and writes the header first.

```as
# 1 KB ROM mapped at $FC00-$FFFF
.OUTPUT "game.rom" FIXED 1024 PAD $FF

# Segment sizes are known before anything is written: sum the DATA ones
dataSize = 0
.FOR s OF .UNWRITTEN_SEGMENTS
	.IF s.name != "CODE" && s.name != "VECTORS"
		dataSize = dataSize + s.size
	.END
.END

.WRITE STRING "GAME"
.WRITE BYTE 1                           # format version
.WRITE BYTE 0
.WRITE WORD .segment("CODE").size
.WRITE WORD dataSize
.WRITE WORD .symbol("reset")            # the entry point
.FILL 4, 0                              # reserved

.WRITE SEGMENT "CODE"
.FOR s OF .UNWRITTEN_SEGMENTS
	.IF s.name != "VECTORS"
		.FILL s.start - $FC00 - .PC, $FF    # up to the segment address
		.LOG "adding ", s.name, " at ", .PC
		.WRITE SEGMENT(s.name)
	.END
.END

.IF .PC > 1024 - 6
	.ERROR "data overlap the vectors"
.END
.WRITE SEGMENT "VECTORS" AT 1024 - 6
```

Excerpts of `game.rom` (`xxd`): the bytes between are `$FF`, the `PAD` value:

```text
00000000: 4741 4d45 0100 3000 6000 10fc 0000 0000  GAME..0.`.......   <- header
00000010: 78d8 a2ff 9a4c 10fc 40ff ffff ffff ffff  x....L..@.......   <- CODE: sei, cld, ldx #$FF...
   ...
00000100: 4441 5441 2031 ffff ffff ffff ffff ffff  DATA 1..........   <- DATA1
   ...
00000140: 4441 5441 2032 ffff ffff ffff ffff ffff  DATA 2..........   <- DATA2
   ...
00000180: 4441 5441 2033 ffff ffff ffff ffff ffff  DATA 3..........   <- DATA3
   ...
000003f0: ffff ffff ffff ffff ffff 18fc 10fc 18fc  ................   <- VECTORS: NMI, RESET, IRQ
```

The header, byte by byte:

| Offset | Bytes         | Is                                              |
| ------ | ------------- | ----------------------------------------------- |
| `$00`  | `47 41 4d 45` | `"GAME"`                                        |
| `$04`  | `01 00`       | the format version, and a reserved byte         |
| `$06`  | `30 00`       | the size of `CODE`: `$30` bytes                 |
| `$08`  | `60 00`       | the size of the data: `$20 + $30 + $10` = `$60` |
| `$0A`  | `10 fc`       | the entry point, `reset`: `$FC10`               |
| `$0C`  | `00 00 00 00` | reserved                                        |

## Source format

A linker script is written like assembler source: directives start with a dot, are case-insensitive, and take the same [expressions](../../REFERENCE.md#values-and-expressions) (numbers, strings, arrays, objects, operators, [system functions](../../REFERENCE.md#system-functions)).

- **Comments** start with `#`, or are written `//` and `/* … */`. `;` is _not_ a comment: that is what tells a linker script from assembler source.
- **Variables** are assigned with `=`, and can be reassigned:

    ```as
    romSize = 32 * 1024
    .OUTPUT "game.rom" FIXED romSize
    ```

- There are no labels and no CPU instructions.
- **Errors** are reported like the assembler's: `rom.linker.asm:3:16: error: Segment 'NOPE' not found.`, then the script line with a caret under the column. In an included script or a macro body, they say through which `.INCLUDE` or macro call it was reached. Warnings (`.WARNING`) are located the same way.

## Output file

```as
.OUTPUT "<file>" [FIXED <size> [PAD <value>] | MAX <size>]
```

Sets the name of the output file, relative to the project file. A linker script has to have one: it is the only place that names the file, `output.object.path` being an error with a script.

- `FIXED <size>`: the file is exactly `size` bytes. What the script doesn't write is filled with `PAD` (default `0`). Writing more is an error.
- `MAX <size>`: the file grows with what is written, up to `size` bytes. Writing more is an error.

A script can write several files, one `.OUTPUT` after the other: a name not used yet starts a new output, with its own `FIXED` or `MAX`, its own `.PC` and `.IMAGE_END`, and its own sections (`AT` is an offset of the output being written). The name of an output already started goes back to it, and what follows is written after what is there; its size is given once, so `.OUTPUT "a.bin" FIXED 4` a second time is an error. The first `.OUTPUT` names the output the script has written to before it, if any. A segment can be written to several outputs.

```as
.OUTPUT "main.bin" MAX $8000
.WRITE SEGMENT "RELOC"
.WRITE SEGMENT "CLI"

.OUTPUT "runtime.bin" FIXED $2000
.WRITE SEGMENT "RUNTIME"
```

The project's CLI writes them all, in the order the script names them; a library user reads `assembler.linker.outputFiles` (`link()` returns the first one).

Whatever the script asks, each file is at most the project file's `input.linker.maxSize` bytes (default 1 MB, at most 16 MB): a `FIXED` or `MAX` size over it, or a write going past it (`AT` an offset included), is an error.

## Writing data

The script writes to the output file, one item after the other. `.PC` is the offset where the next item goes.

```as
.WRITE <type> <value> [AT <offset>]
```

| Type              | Writes                                                                   |
| ----------------- | ------------------------------------------------------------------------ |
| `SEGMENT <name>`  | The content of a segment, padded to its size when it is a fixed segment  |
| `MODULE <name>`   | Every segment of a [module](#modules), in the order they were first used |
| `BYTE <value>`    | A byte, `0` to `255`                                                     |
| `WORD <value>`    | 2 bytes, `0` to `$FFFF`                                                  |
| `LONG <value>`    | 4 bytes, `0` to `$FFFFFFFF`                                              |
| `BYTES <array>`   | The bytes of an array                                                    |
| `STRING <string>` | The characters of a string, one byte each                                |

```as
.WRITE SEGMENT "CODE"
.WRITE WORD $1234
.WRITE BYTES [1, 2, 3]
.WRITE BYTE .lobyte(addr)
.WRITE BYTE 0 AT 2          # overwrite the byte at offset 2
```

A segment can be written more than once: each write appends a copy.

**Value.** The value is any expression. It runs to the end of the line, or to `AT`. It can also be written in parentheses, right after the type: `.WRITE SEGMENT s.name` and `.WRITE SEGMENT(s.name)` are the same.

**Byte order.** `.ENDIAN BIG` or `.ENDIAN LITTLE` sets the byte order of the words and longs that follow: `.WRITE WORD`, `.WRITE LONG`, and the data directives below. The default is little-endian.

**`AT <offset>`** writes at that offset of the output instead of appending, and doesn't move `.PC`. Like a [section](#sections), it is written once the output is complete: over what is there, whatever is written after it. An output that isn't `FIXED` is padded with `0` up to the offset. In a section too, the offset is an offset of the output.

The assembler's data directives work too, and always append:

| Directive                                                    | Writes                                                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `.byte`, `.word`, `.long` `<value> [, <value> …]`            | 8, 16, 32-bit values, in the `.ENDIAN` byte order                                                       |
| `.string`, `.cstring`, `.pstring`, `.pstringlong` `"<text>"` | A string: plain, zero-terminated, preceded by its length on 1 byte, on 2 bytes                          |
| `.fill <count> [, <value>]`                                  | `count` bytes of `value` (default `0`)                                                                  |
| `.align <boundary> [, <value>]`                              | `value` bytes (default `0`) up to the next multiple of `boundary`, counted from the start of the output |

## Sections

A section writes at a given offset of the output, over what is there.

```as
.SECTION <name> AT <offset>
```

What follows is written at `offset`, one item after the other, until the next `.SECTION`. In a section, `.PC` is the offset in the output where the next byte goes. Sections are applied at the end, in order, once the output is complete and padded: they overwrite it, and a later one overwrites an earlier one. A section past the end of the output extends it: an output that isn't `FIXED` is padded with `0` up to the section, and a `FIXED` one is then too large, which is an error.

```as
.SECTION <name>
```

without `AT` goes back to appending to the output.

```as
.OUTPUT "game.rom" FIXED $8000 PAD $FF
.WRITE SEGMENT "CODE"

.SECTION HEADER AT $7FF0
.WRITE STRING "MYGAME"
.WRITE WORD $0100

.SECTION REST
.WRITE SEGMENT "DATA"       # appended after CODE
```

Everything written in a section goes to the section, segments and modules too. So a segment can be placed at an offset with a section, or with `AT`:

```as
.SECTION TOP AT $7FFA
.WRITE SEGMENT "VECTORS"

.WRITE SEGMENT "VECTORS" AT $7FFA     # the same
```

## Modules

A module is a group of segments. In the source, `.module <name>` starts a module: the segments used after it belong to it, until the next `.module` (see [Modules](../../REFERENCE.md#modules) in the reference).

```as
.segment CODE { start: $8000, size: $100 }
.segment LIBCODE { start: $A000, size: $100 }

.module GAME
.segment CODE
    ...
.module LIB
.segment LIBCODE
    ...
```

The script writes a whole module with `.WRITE MODULE`:

```as
.WRITE MODULE "LIB"
.FOR m OF .UNWRITTEN_MODULES
	.WRITE MODULE(m.name)
.END
```

`.module` only works with segments defined in the source, before the first `.module`: see [Limitations](#limitations).

## System variables

Read-only values, prefixed with a dot.

| Variable              | Value                                                                            |
| --------------------- | -------------------------------------------------------------------------------- |
| `.pc`                 | Offset in the output where the next item goes                                    |
| `.image_end`          | The size of the output: its `FIXED` size, otherwise what has been written so far |
| `.filename`           | The current script file                                                          |
| `.segments_list`      | Every segment, as an array of [segments](#segments-and-modules)                  |
| `.unwritten_segments` | The segments not written yet                                                     |
| `.modules_list`       | Every module, as an array of [modules](#segments-and-modules)                    |
| `.unwritten_modules`  | The modules not written yet                                                      |

The function `.segment("<name>")` returns a segment by name.

### The source's symbols

The function `.symbol("<name>")` gives the value of a symbol of the assembled source: an entry point, a version number, a size computed in the source. The name is a string, so it can be computed (`.symbol(s.name + "_END")`), in any case. A symbol of a namespace is `.symbol("gfx::TILES")`, of the global one `.symbol("main")` or `.symbol("global::main")`, whatever namespace the source ends in. A variable gives its last value. A constant of the project file's `input.symbols`, or of `-D` on the command line, is one of the source's: a build setting the script reads, as the disk's size `.symbol("DISK_KB")`.

```as
.WRITE WORD .symbol("VERSION")

entry = .symbol("main")       # CODE+$0012, in a relocatable segment
.WRITE LONG entry.offset      # $12
.WRITE STRING entry.segment   # "CODE"
```

A label in a relocatable segment stays a [relocatable value](../../REFERENCE.md#segments): writing it is an error (`CODE+$0012 is relocatable: its address is only known when it's loaded, and a number is needed here.`); its `.offset` and `.segment` are a number and a string. A symbol that isn't defined is an error (`Symbol 'mian' isn't defined in the source.`), and so is a function. A `.proc`'s labels and a macro's are local to it, so they can't be read. In a source, `.symbol()` doesn't exist.

### Segments and modules

A segment has the fields `name`, `start` (its address, 0 for a relocatable one), `size`, `data` (its bytes), `pad`, `resizable`, `relocatable`, `emitted` (once written), `banksize` (only when [the segment gives one](../../REFERENCE.md#segments): test it with `.has(seg, "banksize")`), `attrs` and `relocs`. `resizable`, `relocatable` and `emitted` are 1 or 0: `!seg.relocatable`, `.iif(seg.resizable, …)`.

- `attrs`, its [attributes](../../REFERENCE.md#segments): the keys of its definition the assembler doesn't know, in lowercase. `.segment CODE { reloc: true, kind: $1000 }` gives `code.attrs.kind`; reading one the segment doesn't have is an error (`Property 'kind' does not exist on object.`): test it first with `.has(code.attrs, "kind")`.
- `relocs`, its [fixups](../../REFERENCE.md#segments), an array of `{ offset, size, shift, segment, targetOffset }`: where the bytes of a relocatable value are in the segment, how many, how many bits its address is shifted right (0, 8 or 16), and the segment and offset of the value. The names are read as written: `r.targetOffset`.

A module has `name`, `segments` (an array of segments) and `size` (the sum of their sizes).

```as
.FOR s OF .segments_list
	.LOG s.name, " ", .hex(s.start), " ", s.size
.END

code = .segment("CODE")
.LOG "CODE is ", code.size, " bytes"
```

A field of a function's result can be read directly: `.segment("CODE").size`.

A relocation record for each fixup, after the segment's kind:

```as
code = .segment("CODE")
.WRITE WORD code.attrs.kind
.FOR r OF code.relocs
	.WRITE BYTE r.size
	.WRITE BYTE r.shift
	.WRITE LONG r.offset
	.WRITE LONG r.targetOffset
.END
```

## Other directives

| Directive                                            | Effect                                                 |
| ---------------------------------------------------- | ------------------------------------------------------ |
| `.include "<file>"`                                  | Run another script file, relative to the current one   |
| `.if` / `.else` / `.end`                             | [Conditional](../../REFERENCE.md#conditional-assembly) |
| `.for … of …` / `.repeat`                            | [Loops](../../REFERENCE.md#loops)                      |
| `.macro` / `.end`                                    | [Macros](../../REFERENCE.md#macros), called by name    |
| `.log`, `.warning`, `.error` `<value> [, <value> …]` | Print the values; `.error` stops the link              |

`.log` writes to the listing, with the linker's own report (`--- Linker Begin ---`, the output file name, `--- Linker End ---`), when the project file turns the linker's listing on. Warnings and errors always go to the console as well.

```yaml
output:
    listing:
        pass2: true
        linker: true
```

## Apple IIgs OMF output

[`lib/omf.linker.asm`](../../lib/omf.linker.asm) is a script library writing an Apple IIgs OMF load file, an S16. Copy it next to your script and include it:

```as
.include "omf.linker.asm"
.OUTPUT "game.s16"
OMF_FILE "main"
```

`OMF_FILE "<entry>"` writes every segment, in their order, numbered from 1, as an OMF version 2.0 segment (GS/OS Reference, appendix F): its header, its bytes in one LCONST record, a RELOC record for each [fixup](../../REFERENCE.md#segments) to its own segment, an INTERSEG for each fixup to another one, and END. The program starts at the symbol `entry`, which must be in the first segment, where GS/OS starts it.

The segments must be relocatable: a segment with a `start` is an error. Their [attributes](../../REFERENCE.md#segments), and their `banksize`, give the header's fields, with defaults:

| Key        | Field    | Default                                           |
| ---------- | -------- | ------------------------------------------------- |
| `kind`     | KIND     | `$0000`, static code; `$0001` is data             |
| `segname`  | SEGNAME  | The segment's name                                |
| `loadname` | LOADNAME | 10 spaces; up to 10 characters                    |
| `banksize` | BANKSIZE | `$10000`: it can't cross a bank; `0` for anywhere |
| `align`    | ALIGN    | `0`                                               |

```as
.segment CODE { reloc: true }
.segment DATA { reloc: true, kind: $0001, loadname: "MAIN" }
```

A segment larger than its `banksize` is an error, from the assembler when the segment gives one, from the library for its default, `$10000`; so is a `loadname` over 10 characters. Not written yet: the compact records (cRELOC, cINTERSEG, SUPER), DS for trailing zeros, ExpressLoad. The file's ProDOS type, `$B3`, is in its directory entry, not in the file.

## Limitations

- `.module` fails ("Segments were used before any module was defined") when the project file defines segments, as the first one is selected before the source starts.
