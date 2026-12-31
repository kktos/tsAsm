# tsAsm Reference

The complete syntax of the tsAsm assembler. For installation and command-line usage, see the [README](README.md).

- [Source format](#source-format)
- [Values and expressions](#values-and-expressions)
- [Symbols and labels](#symbols-and-labels)
- [Enums](#enums)
- [Program counter and segments](#program-counter-and-segments)
- [Data](#data)
- [Strings](#strings)
- [Structured data: `.define`](#structured-data-define)
- [Structs](#structs)
- [Conditional assembly](#conditional-assembly)
- [Loops](#loops)
- [Macros](#macros)
- [Functions](#functions)
- [Procedures](#procedures)
- [Namespaces](#namespaces)
- [Files](#files)
- [Messages and listing](#messages-and-listing)
- [Assembler settings](#assembler-settings)
- [System variables](#system-variables)
- [System functions](#system-functions)
- [CPU](#cpu)

## Source format

A line holds an optional label, then an instruction, a directive or an assignment, then an optional comment.

```as
start:  lda #$00    ; load 0
        sta $D020
```

- Directives start with a dot: `.db`, `.macro`, … Their names are case-insensitive. The dot is glued to the name, and the name is followed by a space, the end of the line or a comment: `.db $41`, not `. db $41` or `.db$41`. A [system function](#system-functions) is written with its `(` glued, `.str("A")`, so it's never read as a directive: `.str("A")` can't start a statement, but `.str ("A")` is the `.str` directive.
- Symbol names are case-insensitive: `Loop` and `LOOP` are the same symbol.
- Outside comments and strings, a character the assembler doesn't recognise is an error, even in code that isn't assembled (a false `.if`). A byte order mark at the start of a file is ignored.
- Blocks (`.if`, `.repeat`, `.for`, `.macro`, `.proc`, `.define`, …) end with `.end`, or can be written with braces:

```as
.repeat 2 {
    nop
}
```

### Comments

```as
; line comment
lda #0  ; end-of-line comment
// line comment, C style
/* block comment,
   over several lines */
```

A block comment without its closing `*/` is an error.

## Values and expressions

### Numbers

```as
.db 170           ; decimal
.db $AA, 0xAA     ; hexadecimal
.db %10101010     ; binary
.db 0b1010_1010   ; binary, with _ as a digit separator
.dw $FF_FF, 1_000 ; in hexadecimal and decimal too
```

A `_` between digits groups them, in any base: it's ignored, `$FF_FF` is `$FFFF`. It goes between two digits only: `$_FF`, `0x_FF`, `$FF_`, `1__000` are errors. A number starts with a digit, `$`, `%`, `0x` or `0b`: `_100` is a symbol's name, and `%_1010` the modulo of `_1010`.

A number can't run into a letter or a digit outside its base: `123abc`, `0b2` or `$12g` is an error.

### Strings and characters

Strings use double or single quotes: `"Hello"` or `'Hello'`. A string ends on its line: a missing closing quote is an error. A one-character string used as a number is its character code, on every CPU: `lda #"A"` loads `$41`, `"A"+1` is `$42`, `$80|"H"` is `$C8`, and `"9"-"0"` is `9`. Between two strings, `+` still joins them and `=`, `==`, `!=` compare their text: `"A"+"B"` is `"AB"`. A longer string is never a number: `"AB"+1` is an error.

Escape sequences: `\n`, `\r`, `\t`, `\b`, `\f`, `\'`, `\"`, `\\`, and `\xHH` for a character code in hexadecimal. Any other is an error, `"\q"` → `Unknown escape sequence '\q': …`, and so is `\x` without two hexadecimal digits: write `\\` for a backslash. A backslash doesn't carry a string on to the next line.

Each character becomes one byte, its code: a character above 255 (like `€`) doesn't fit and is an error.

```as
.text "Line1\nLine2"
.text "\x41"    ; "A"
```

In double quotes, `${expression}` inserts the value of an assembly expression. String values are inserted directly and numbers are converted to decimal. Use `.hex(value)` for hexadecimal with the `$` prefix, or `.str(value, 16)` for hexadecimal digits alone. In double quotes, `\${` emits a literal `${`. Single-quoted strings treat `${` literally. When emitting a string, define the values it uses before the directive so the assembler can calculate its length in pass one.

```as
name = "Ada"
score = 41
.text "Hello, ${name}! Score: ${score + 1}"  ; Hello, Ada! Score: 42
.text "Address: ${.hex($C000)}"              ; Address: $C000
```

### Arrays and objects

```as
list = [5, 6, 7]
.db list[1]         ; 6
```

Arrays and objects also come from [`.define`](#structured-data-define) blocks, where object properties are read with a dot: `sprites[0].x`.

Data directives only emit numbers and strings: `.db list` is an error. Index the array (`list[1]`), read the object's field, or spread the array to emit every element (`.db ...list`, see [Data](#data)).

`.range()` and `.map()` build an array in one expression, without a loop: see [Building an array](#building-an-array).

### Operators

| Operators           | Meaning                                                                                                                                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `+` `-` `*` `/` `%` | Arithmetic. `/` is not an integer division: `7 / 2` is `3.5` (see `.floor`, `.ceil`, `.round`).                                                                                                       |
| `-` (unary)         | Negation                                                                                                                                                                                              |
| `<<` `>>`           | Shifts                                                                                                                                                                                                |
| `&` `\|` `^`        | Bitwise AND, OR, XOR. Bitwise and shift results are 32-bit: unsigned when the operands are not negative (`$80000000 >> 4` is `$08000000`), signed (two's complement) when one is (`-8 >> 1` is `-4`). |
| `=` or `==`, `!=`   | Equality. Works on numbers and on strings.                                                                                                                                                            |
| `<` `<=` `>` `>=`   | Numeric comparison                                                                                                                                                                                    |
| `!` `&&` `\|\|`     | Logical NOT, AND, OR. The result is `1` (true) or `0` (false).                                                                                                                                        |
| `<` `>` (unary)     | Low byte and high byte: bits 0–7 and 8–15 of any value, the bits above dropped (`>$12345` is `$23`), a negative value in two's complement (`>-1` is `$FF`).                                           |
| `^` (unary)         | Bank byte, bits 16–23 of any value: `lda #^table`, `^$12345678` is `$34`. Unary where an operand starts, XOR after one: `1 ^ ^table` is `1` XOR the bank byte, as `<` and `>` are also comparisons.   |
| `+` on strings      | Concatenation: `"A" + "B"` is `"AB"`                                                                                                                                                                  |

Precedence follows [ca65](https://cc65.github.io/doc/ca65.html#ss5.5), from the tightest binding to the loosest. Operators on the same line are evaluated left to right.

1. Unary `-`, `<`, `>`, `^`, `!`
2. `*` `/` `%` `&` `^` `<<` `>>`
3. `+` `-` `|`
4. Comparisons: `=` `==` `!=` `<` `<=` `>` `>=`
5. `&&`
6. `||`

So `1 + 2 << 1` is `5` and `2 ^ 3 && 1` is `1`. Unlike ca65, `!` only applies to the value right after it: `!0 && 0` is `0`.

Parentheses group sub-expressions.

```as
addr = $1232
    lda #<addr  ; $32
    lda #>addr  ; $12
```

An expression can't be empty: `lda #`, `lda ,x`, `x =`, `.org`, `.db 1,`, `.fill 2,`, `.align 4,`, `[1,,2]` or `.array(1,)` with nothing where the value goes is an error, `Missing expression.`, not `0`.

## Symbols and labels

### Labels

A label marks the current address. The colon is optional.

```as
loop:
    dex
    bne loop
exit
    rts
```

### Local labels

A label starting with `:` is local: it is only visible between two regular labels, so the same name can be reused.

```as
clear:
:loop   dex
        bne :loop
fill:
:loop   dey             ; another :loop
        bne :loop
```

The prefix can be another char: see [`.option local.prefix`](#assembler-settings).

### Anonymous labels

A lone `:` (followed by a space, a comment or the end of the line) defines an anonymous label. `:-` refers to the previous one and `:+` to the next one, in source order, whatever their addresses: two segments at the same address don't see each other's labels. Repeat the sign or add a number to go further: `:--`, `:++`, `:-3`. The marker can be another char: see [`.option anon.marker`](#assembler-settings).

```as
:   dex
    bne :-      ; back to the previous ':'
    beq :+      ; forward to the next ':'
    nop
:   rts
```

### Constants and variables

```as
HEIGHT .equ 25          ; a constant
WIDTH = 40              ; a variable
SIZE = WIDTH * HEIGHT

.let "pos" + "X" = 10   ; a variable too, its name computed from a string expression: defines POSX
.const "max" + "X" = 39 ; a constant with a computed name: defines MAXX
```

`.equ` defines a constant, and so does a label: it can't be defined again (`Symbol 'HEIGHT' redefined.`), and `=` can't change it (`Can't redefine constant 'HEIGHT'.`).

`.const <name> = <value>` defines a constant using the name syntax of `.let`. A bare identifier is the name itself (`.const limit = 10`). Parenthesize a symbol to use the string it holds (`.const (member) = id`). Both directives take an unqualified name. Define `width` inside `.namespace video` and use `video::width` to read it from another namespace.

The project file can define constants too, a build setting such as a disk's size: its `input.symbols` (`DISK_KB: 800`), or `-D DISK_KB=140` on the command line (see the [README](README.md#project-file)). The source starts with them, in the global namespace, in both passes: `.def(DISK_KB)` is 1 from the first line. They are constants as `.equ`'s: defining one again is an error, its note at the project file.

`=` and `.let` assign a variable: it can be assigned again, and a use has the value of the last assignment before it.

```as
count = 1
    .db count           ; 01
count = count + 1
    .db count           ; 02
```

A constant, or a variable assigned once, can be used before it's defined. A variable assigned more than once can't: its value there is ambiguous, so `.db v` / `v = 1` / `v = 2` is an error (`Variable 'V' is used before it's assigned, and it's assigned more than once: its value here is ambiguous.`). Assign it before using it.

## Enums

`.enum <name>` defines constants in a namespace of that name. Write each member as `name` or `name = expression`. Separate members with a comma or a line break. A comma at the end of a line is optional. Close the block with `.end` or enclose it in braces.

```as
.enum Color
    black
    red = 5
    white
    blue = white + 4
    green
.end

    .db Color::black, Color::red, Color::white, Color::blue, Color::green
    ; 00 05 06 0A 0B
```

The same enum can be written on one line as `.enum Color { black, red = 5, white, blue = white + 4, green }`.

Numbering starts at 0 and continues at the previous member's value plus 1. Explicit values must be safe integers, including negative values. Their expressions can use symbols already defined, including earlier members by their unqualified names. Member names are case-insensitive and must be unique in the namespace. Different members may share a value. The declaration emits no bytes.

The first `.enum` or `.namespace` declaration owns the name, regardless of case. An enum name can be declared only once, and only its declaration can define members. Use qualified names such as `Color::red` to read members from outside the declaration.

`.size(Color)` returns the number of declared members, 5 in this example. Members that share a value each count once. An empty enum has size 0.

`.db ...Color` emits the enum's member values in declaration order. See [Data](#data) for the other numeric data directives that support enum spread.

## Program counter and segments

`*` and `.pc` give the current address.

```as
.org $1000      ; set the program counter
* = $1000       ; same
    jmp * + 3
```

The address `.org` or `* =` sets must be known where it's read, as pass 1 places the code after it: a symbol in it is defined before. `.org later` with `later` defined after it, a label or a constant, is an error: `The .org address uses a symbol defined after it: define the symbol before the .org.`

At the start of a statement, `*` is only for `* =`: `*` alone, `* nop` or `*:` are errors (`Syntax error - Expected '=' after '*': set the PC with '.org $1000'.`), and so is `*` after a word that isn't an instruction, read as a label, `brl *` on the 6502 (`Syntax error - (Unknown opcode?) Unexpected '*' after BRL`). `*` isn't a symbol: `* .equ $1000` is `Syntax error - '*' is the PC, not a symbol .EQU can define: set it with '.org $1000'.`

The program counter stays in the CPU's address space: 16 bits on the 6502, 65C02 and 6809, 24 on the 65816, 32 on the RV32I. An address outside it is an error, never wrapped: `.org $10000` on the 6502 is `Address $10000 is outside the 6502's address space ($0..$FFFF).`, and so is a negative one. Code can end at the top of it, with its last byte at `$FFFF`, but not go past it: a statement whose bytes do, an instruction, data, `.fill`, is an error (`The PC goes past $FFFF, the top of the 6502's address space, to $10001.`). So is `.cpu` switching to a CPU the PC is past the top of.

On a CPU whose PC stays in its bank, the 65816 (its PC is 16 bits, the bank doesn't follow it), an instruction can't cross a bank: one at `$01FFFE` taking 3 bytes is `The instruction at $1FFFE crosses into bank $02: the 65816's PC stays in its bank.` One whose last byte is at `$01FFFF` is fine, and data can cross a bank, as long addressing and indexing reach the next one. In a relocatable segment, the bank is only known when it's loaded: it isn't checked.

### Segments

Code is assembled into segments. The command line tool defines them in the project file (`input.segments`). They can also be defined in the source:

```as
.segment BOOT { start: $0800, end: $08FF }
.segment DATA { start: $2000, size: $100, pad: $FF }
```

A segment needs a `start`, and an `end` or a `size`, not both: a `size` of `0` makes one that grows as code is written to it. Each key is given once, in any case: `start` and `START` are the same key.

`pad` is the byte filling what the code doesn't write, up to the segment's size: `0` by default. The project file's `input.segments` take it the same way (`padValue`, its old name there, is an error), the segment map file writes it, and the linker script reads it as `seg.pad`.

A segment is in the address space of the CPU it's selected with, checked when it's selected, even before anything is written: on the 6502, `.segment HIGH` with `{ start: $FFF0, size: $100 }` is `Segment 'HIGH' ($FFF0..$100EF) doesn't fit in the 6502's address space ($0..$FFFF).`, one that grows is checked from its `start` (`Segment 'HIGH' starts at $10000, outside …`), a relocatable one by its `size` (`Segment 'HIGH' is $10001 bytes, more than …`). So `.cpu` comes before the `.segment` selecting a segment over `$FFFF`. The project file's first segment, selected before the source starts, is checked against the CPU the source starts with, the project file's `cpu`.

A segment can be given the size of its bank, `banksize`, `0` (no bank, as without it) or a power of two: a 65816 bank (`$10000`), a cartridge's (`$2000`). A fixed segment then stays in one bank, from its `start` to its end: `.segment BANK1 { start: $9000, size: $2000, banksize: $2000 }` is `Segment 'BANK1' ($9000..$AFFF) crosses a bank: its banksize is $2000.` A relocatable one is no bigger than its bank (`Segment 'CODE' is $101 bytes, more than its banksize, $100.`), as its loader keeps it in one. A segment that grows is checked at the write taking it past its bank. `banksize: $3000` is `Segment 'DATA': its banksize, $3000, isn't 0 (no bank) or a power of two.` The project file's `input.segments` take it the same way, and the linker script reads it as `seg.banksize`, there only when the segment gives one.

A relocatable segment has no address until it's loaded: it's declared with `relocatable: true` (or `reloc: true`), and has no `start` nor `end`, which are errors. Its `size` is optional: without one, it grows. `.org` and `* =` are errors in it. Only a [linker script](src/linker/linker_script.md) can place it: linking without one is an error (`Segment 'CODE' is relocatable: it needs a linker script to place it.`).

```as
.segment CODE { relocatable: true }
.segment TABLES { reloc: true, size: $100 }
```

Any other key is an attribute: the assembler doesn't read it, it keeps it for the [linker script](src/linker/linker_script.md), which reads it as `seg.attrs.<key>` (an output format's segment kind, its load name…: see the [OMF library](src/linker/linker_script.md#apple-iigs-omf-output)). Its key is in lowercase, `KIND` and `kind` being the same, given once; its value is a number or a string, an expression of symbols defined before the `.segment`. A misspelled key, `sise: 4`, is an attribute too, not an error. The project file's `input.segments` take them the same way.

```as
.segment CODE { reloc: true, kind: $1000, loadname: "MAIN" }
```

Its labels, `*` and `.PC` in it are relocatable values: a segment and an offset from its start, `CODE+$0012`, not a number. In expressions:

- `label + n`, `n + label` and `label - n` are relocatable;
- `end - start`, two labels of the same segment, is a number; of two segments, an error;
- `<label`, `>label`, `^label`, and `.lobyte()`, `.hibyte()`, `.bankbyte()`, are one byte of it, still relocatable (`>CODE+$0012`);
- anything else is an error, as its address is only known when it's loaded: `label * 2`, `label & $FF`, a comparison, `-label`, `.hex(label)`, and a relocatable value where a number is needed (`.if`, `.assert`, `.repeat`, `.fill`, `.align`, `.org`, a segment's bounds).

A variable or a constant can hold one (`next = label + 2`), an array too, and `.iif()` can give one. Its fields are numbers and strings, known before it's loaded: `label.segment` is its segment's name (`"CODE"`), `label.offset` its offset there (`$12`). Any other field is an error, and so is a field of one byte of it (`x = >label` / `x.offset`).

Written in the code or the data, a relocatable value is its offset, and a fixup is recorded where it goes: the loader adds its segment's address there. Each segment keeps its fixups in `relocs`, which the linker script reads as `seg.relocs`: `{ offset, size, shift, segment, targetOffset }`, where its bytes are in the segment, how many, how many bits the address is shifted right (0, 8 for `>`, 16 for `^`), and the segment and offset of the value.

- **Data:** `.dw label` and `.dl label` record the element's 2 or 4 bytes. `<`, `>` and `^` give one byte: `.db >label`, and `.dw <label`, the byte then 0, its fixup on that byte. A whole address in a `.db` is an error: `.DB value: CODE+$0012 is a whole address: take one byte of it with <, > or ^.`
- **6502 and 65C02 operands:** a relocatable address is absolute, never zero page whatever its offset, with a fixup of 2 bytes: `jmp label`, `lda label,x`, `jmp (label)`. An immediate takes one byte: `lda #<label`, `lda #>label`; `lda #label` is an error. A relocatable address can't be in zero page: `lda (label),y`, `lda.b label`, `stx label,y` are errors.
- **65816 operands:** a relocatable address is never direct page either. It's absolute in the instruction's own segment, and long in another, whose bank is only known when it's loaded, with a fixup of 3 bytes: `lda msg` from another segment is `af 00 00 00`, as are `jsl label`, `jml label`, `lda.l label`; `.w` makes it absolute (`lda.w msg`), a fixup of 2, as `jml [label]` is. An instruction without a long form needs `.w` (`ldx msg` is an error), and `jmp` / `jsr` to another segment are errors: `JSR can't reach DATA+$0000 with an absolute address, as segment 'DATA' is relocatable, its bank only known when it's loaded: jsl reaches it.` A label of another segment defined after the instruction is the error of a symbol defined later: write `.l`, or define it earlier. A stack offset, a bank or a signature can't be relocatable: `lda label,s`, `mvn ^label,$01`, `cop #<label` are errors.
- **Branches:** a branch target is an address in the branch's own segment. In a relocatable one, `bne loop` is the distance between their offsets, without a fixup. A branch to another segment, or from a relocatable segment to a fixed address, is an error: `A branch from relocatable segment 'CODE' can't reach $1000: the distance is only known when it's loaded.`
- **Other CPUs:** their operands can't take a relocatable value yet: `CODE+$0012 is relocatable, and the 6809's operands can't take one: their fixups aren't recorded.`

### A segment's size, known later

A segment that grows has its size once every source is assembled, and `.segment("CODE").size` is only what it is so far. `.sizeof(CODE)` (or `.sizeof("CODE")`) is the size it ends up with: a value only known at the end, written as 0 and patched in when pass 2 is over, so a relocator assembled first can say how much to move:

```
    .segment RELOC
    lda #<.sizeof(CODE)       ; low byte of the size
    ldx #>.sizeof(CODE)
    ...
len: .dw .sizeof(CODE)        ; the whole size, 2 bytes
last: .dw .sizeof(CODE) - 1   ; the copy loop's last byte
```

- It takes `+ n` and `- n`, and `<`, `>` and `^` for one byte of it (`.lobyte()`, `.hibyte()`, `.bankbyte()` too). Anything else is an error: `Operator '*' can't take sizeof(CODE), a segment's size: it only takes + n, - n, and <, > or ^.` So is a number needed where it's used (`.if`, `.fill`, `.repeat`, `.org`…): `sizeof(CODE) is a segment's size: a size is only known when every source is assembled, and a number is needed here.`
- It is written in data (`.dw`, `.dl`, a struct field: a `.db` takes one byte of it) and as an immediate (`lda #<.sizeof(CODE)`, and the 65816's 16-bit immediates). As an address it's an error: `LDA needs an address here, and sizeof(CODE) is a segment's size: only an immediate (#) takes one, or data.` The 6809's operands can't take one yet, as for any relocatable value; its data can.
- A size that doesn't fit where it's written is an error, at the statement: `.sizeof(CODE) is $010000: it doesn't fit in the 2 bytes it's written in.` So is one below 0 (`.sizeof(EMPTY) - 1`). A segment that isn't defined is `Segment 'NOPE' not found.`; one defined further down is fine.
- It works for any segment, fixed (its declared size), growing or relocatable. It isn't a relocation: the linker script doesn't see it in `relocs`. The listing shows the bytes as 0, as the value isn't known when the line is listed.

The listing shows a relocatable label as its segment and offset (`CODE+0012     main:`), the [symbol file](README.md#symbol-file) with the type `reloc`.

`.segment <name>` selects a segment: the following code is assembled into it, starting at its start address the first time, and where it left off when the segment is selected again.

```as
.segment BOOT
    nop
```

### Modules

`.module <name>` starts a module, a group of segments for the [linker script](src/linker/linker_script.md#modules): the segments selected after it belong to it, until the next `.module`. The name is a symbol name or a string expression (`.module "LIB" + "1"`), and each module is defined once.

```as
.segment CODE { start: $8000, size: $100 }
.segment LIBCODE { start: $A000, size: $100 }

.module GAME
.segment CODE
    lda #1
.module LIB
.segment LIBCODE
    rts
```

The linker script writes a module's segments with `.WRITE MODULE "GAME"`. Without a linker script, modules change nothing: every segment is written.

- No segment can be selected before the first `.module` (`Segments were used before any module was defined.`). So modules only work with segments defined in the source: the project file's first segment is selected before the source starts.
- A segment selected in two modules belongs to both, and is written with each.

## Data

| Directive                                      | Emits                                                                                           |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `.db` / `.byte`                                | 8-bit values                                                                                    |
| `.dw` / `.word`                                | 16-bit values, in the CPU's byte order                                                          |
| `.dl` / `.long`                                | 32-bit values, in the CPU's byte order                                                          |
| `.fill` / `.ds` / `.res` `<count> [, <value>]` | `count` bytes of `value` (default `0`); `count` is a whole number, 0 to `$100000` (1 MB)        |
| `.align <boundary> [, <value>]`                | `value` bytes (default `0`) up to the next multiple of `boundary`, which must be a power of two |
| `.hex`                                         | Bytes written as hexadecimal digits                                                             |
| `.incbin "<file>"`                             | The content of a binary file                                                                    |

The CPU's byte order is little-endian (`.dw $1234` gives `34 12`), except on the 6809, which is big-endian (`12 34`).

A string is its characters, one value each: `.db "AB"` is `.db "A", "B"`, and `.dw "AB"` is `.dw "A", "B"`, `41 00 42 00`. A character above 255 is an error.

A `.fill` writes 1 MB at most: a bigger block takes several, `.fill $200000` being `.FILL count: $200000 is more than $100000 bytes (1 MB): split it into several .FILL.` So does an `.align`, its padding at most 1 MB: at `$1`, `.align $400000` is `.ALIGN $400000 at $1 pads $3FFFFF bytes: more than $100000 (1 MB).`

```as
.db $01, 2, "A"
.dw $1234           ; 34 12
.dl $01020304       ; 04 03 02 01
.dw "AB"            ; 41 00 42 00
.fill 4, $EA        ; EA EA EA EA
.align $100         ; pad up to the next page

.hex
    0E 60 0B 00
    38 43 23 00
.end
.hex { 0E 60 0B 00 }
.hex 0E 60 0B 00
```

`.hex` data is digits only, in pairs, with optional spaces and comments: quoted strings are rejected.

`...` spreads an array or a bare [enum](#enums) name in `.db`, `.dw`, `.dl` and their aliases. The array or enum must be defined before the directive so the assembler can place what follows. An enum emits one value per member in declaration order, including members that share a value. An empty enum emits no bytes. Each value follows the directive's usual range and byte-order rules.

```as
table = [2, 3]
.db 1, ...table, 4      ; 01 02 03 04
.dw ...[$1234, 5]       ; 34 12 05 00
.enum Mode { running = 4, idle = 0, paused = idle }
.db ...Mode            ; 04 00 00

.macro bytes ...values  ; a macro's rest parameter can be spread too
    .db ...values
.end

.db ... .map(.range(0, 4), .lobyte)    ; an array built in the directive, see .map()
```

`... .map(…)` is easier to read with its space: `....map(…)` is the same, `...` then `.map`.

## Strings

| Directive                        | Emits                                                        |
| -------------------------------- | ------------------------------------------------------------ |
| `.text` / `.str` / `.string`     | The characters                                               |
| `.cstr` / `.cstring` / `.asciiz` | The characters, then a `0` byte                              |
| `.pstr`                          | A length byte, then the characters                           |
| `.pstrl`                         | A 16-bit length in the CPU's byte order, then the characters |

```as
.text "AB"      ; 41 42
.cstr "AB"      ; 41 42 00
.pstr "AB"      ; 02 41 42
.pstrl "AB"     ; 02 00 41 42
```

Each directive accepts several strings separated by commas, and `...` spreads an array of strings: `.cstr ...names` writes one string per element.

### Character mapping

Use [`.map(text, function)`](#building-an-array) to convert a single string explicitly. Use `.option charmap <function>` to apply the conversion from the next statement on. Give the name of a previously defined user function taking one argument. `.option charmap none` restores the default character codes.

```as
.fn coutChar(c) = c | $80
.option charmap coutChar
.cstr "HELLO"     ; C8 C5 CC CC CF 00
cmp #"H"          ; C9 C8 on the 6502
.option charmap none
```

The function receives each Unicode code point as a string. Character-to-number conversions while the encoder runs use raw code points. The encoder must return an integer from `$00` to `$FF` for every character it is given.

The map applies to string data and to single characters used as numbers, including operands, arithmetic such as `"9"-"0"`, and numeric function arguments. A string still contains its original text, so concatenation, string equality and `.len()` work on that text. String terminators and length prefixes are generated directly.

`charmap` is a source-only [local option](#global-and-local-options). The root source starts with mapping disabled. Each included file inherits the map active at its `.include` statement. It can select another map or disable mapping with `none` for subsequent statements and nested includes. When the included file ends, the includer's map resumes. A macro or function uses the map active at its definition.

## Structured data: `.define`

`.define` loads structured data into a symbol, from a block or from a file. The block is parsed by a data processor: the command-line tool provides `YAML` (the default), `JSON` and `TEXT`. A library user registers their own (see the [README](README.md#library)).

`.define` isn't the `.define` of ca65 nor C's `#define`: it doesn't define text that replaces its name where it's used. For that, write a [macro](#macros) or a [function](#functions).

Inside a YAML or JSON block, numbers follow that format's syntax: write `0xAA`, not `$AA`. A boolean is read as 1 or 0, the assembler has no boolean: `true` is 1, `!cfg.debug` with `debug: true` is 0.

```as
.define sprites
    - { id: 0xAA, x: 0xA0, y: 0x10 }
    - { id: 0xBB, x: 0xB0, y: 0x20 }
.end
    lda #sprites[0].id

.define table AS JSON
    [1, 2, 3]
.end

.define levels from "levels.yml"
```

## Structs

`.struct <name>` … `.end` (or `{ }`) defines a type: its fields' offsets, computed from their sizes, one after the other from 0.

```as
.struct Sprite
    x     .byte 10      ; offset 0, default 10
    y     .byte         ; 1
    tile  .word         ; 2
    name  .res 8, "NPC" ; offset 4, default "NPC" + filler
.end

player: .res Sprite     ; 12 bytes, with x set to 10 and name initialized
hero: .res Sprite {
    x: 20,
    name: "HERO",
}, $FF
enemy = $0300 as Sprite ; no bytes: a Sprite at $0300

    lda player.tile, x  ; player + 2
    lda enemy.name      ; $0304
    lda player          ; its address, as any label
    ldy #Sprite.tile    ; 2, the offset: for lda (ptr),y
    .res .size(Sprite) * 4
```

- **A field** is a name, as written, then its size: `.byte` / `.db` (1), `.word` / `.dw` (2), `.long` / `.dl` (4), or `.res` / `.ds` / `.fill <count>`. The colon is optional, as a label's. A field without a name is padding: `.res 2` alone moves the next offsets. A named `.byte`, `.word` or `.long` field (including aliases) can take one default expression, as in `x .byte 10`. A named `.res`, `.ds` or `.fill` field takes a default after its count, as in `name .res 8, "NPC"`. A string or array supplies the leading bytes, and any remaining bytes take the instance filler. A numeric default, as in `flags .res 4, $FF`, repeats that byte across the field. Default expressions must be known where the struct is defined. The declaration emits no bytes, and padding fields take no default. Other directives, fields without a size and duplicate names are errors. A `.res` count is known where the struct is: a symbol defined after it is an error. A field can embed a type with `.res Point` or `.res Point[4]` (see [Nested structs](#nested-structs)).
- **The struct** is a constant of its scope, an object of its fields' offsets: `Sprite.tile` is 2, `.has(Sprite, "tile")` is 1, the symbol file writes it as an object. The names are as written: `Sprite.TILE` is `'TILE' is not a field of struct Sprite: its fields are x, y, tile, name.` `.size(Sprite)` is its size, 12: a field can be named `size`.
- **An instance** is a symbol whose value is an address and which has a struct: `player.tile` is its address and the field's offset, `.size(player)` its struct's size. Elsewhere it's the address, as any symbol.
    - `.res Sprite` reserves the struct's size, writes field defaults, and makes the label on its line an instance. Fields without defaults and padding use the fill byte (`.res Sprite, $FF`), which is zero by default.
    - `.res Sprite { x: 10, name: "HERO" }` gives fields their values by name. Open `{` on the directive’s line. Initializers and their expressions can span multiple lines, commas separate fields, and a trailing comma is optional. An explicit initializer overrides the entire field default, even when it supplies fewer bytes. Padding, fields with neither a value nor a default, and unused bytes in a `.res <count>` field take the filler. Give it on the same line as the closing `}`, as in `.res Sprite { x: 10 }, $FF`. `.ds` and `.fill` take them too. A `.byte`, `.word` or `.long` field takes a number that fits in it, in the CPU's byte order, as `.db`, `.dw`, `.dl` write it (`{ x: 256 }` is an error), a relocatable address with its fixup, a one-character string its code. A `.res <count>` field takes a string or an array of bytes, the filler after them: `{ name: [1, 2, 3] }`; more bytes than the field's are an error, and so is a number. A name that isn't a field, a field given twice, a `{` after the filler (`.res Sprite, $FF { … }`) or a missing `}` are errors, and so are values for a count that isn't a struct (`.res 4 { x: 1 }`).
    - `= <address> as Sprite`, `.equ` and `.let` too, make one at an address, without bytes: zero page, I/O. The struct is defined before. The value is an address: `p = "ab" as Sprite` is an error, and so are values, as there are no bytes for them (`p = $80 as Sprite { x: 1 }`). An assignment without `as` makes it no instance again.
    - A macro parameter whose argument is an instance is one: `clear p`, with `sta spr.x` in the body.
    - In a relocatable segment, `player.tile` is relocatable too: the label's offset plus the field's.

### Arrays of structs

```as
sprites: .res Sprite[4], $FF
enemies = $0300 as Sprite[4]

    lda sprites[2].tile
    ldy #.size(enemies[2])
```

- The length is a non-negative whole number known at the declaration. `.res`, `.ds` and `.fill` reserve contiguous elements, applying the struct’s defaults to each element and filling the remaining bytes with the optional fill byte (zero by default).
- `as Sprite[4]` types an existing address without emitting bytes. It also works with `.equ` and `.let`.
- Subscripts are zero-based whole numbers. An out-of-bounds index is an error. `sprites` is the base address, `sprites[2]` is the third element’s address, and `sprites[2].tile` adds the field’s offset. In a relocatable segment those addresses remain relocatable.
- `.size(sprites)` gives the total byte size (48 above), and `.size(sprites[2])` gives one element’s byte size (12).

Give individual elements their values in order, starting at index zero:

```as
sprites: .res Sprite[4] {
    { x: 10, name: "HERO" },
    {},
    { x: 30 },
}, $FF
```

Each element uses a braced list of named fields. Separate element blocks with commas, with an optional trailing comma. `{}` keeps an element’s defaults and advances to the next element. Omitted trailing elements and unspecified fields keep their defaults. The fill byte after the outer `}` applies throughout the array. Excess elements, missing element blocks and invalid field values are errors.

### Nested structs

```as
.struct Point
    x .word 10
    y .word 20
.end

.struct Player
    flags .byte
    pos   .res Point
    trail .res Point[4]
.end

hero: .res Player, $FF

    lda hero.pos.x
    ldy #Player.pos.y
    lda hero.trail[2].x
```

- `.res Point`, `.ds Point` and `.fill Point` embed a previously defined struct. Use `Point[4]` to embed an array. Fields are stored consecutively with no automatic padding.
- `hero.pos` is the embedded struct's address and `Player.pos` is its byte offset. Field paths such as `hero.pos.y` and `Player.trail[2].x` add each field and element offset to that base. `.size(hero.pos)` gives the embedded struct's size, and `.size(hero.trail)` gives the entire array's size.
- Reserving an enclosing struct applies the embedded types' defaults to all named fields and array elements. Padding, including unnamed reservations, and any remaining bytes take the enclosing instance's fill byte. Embedded declarations take their defaults from their types.

An embedded struct can take explicit values in a nested initializer:

```as
hero: .res Player {
    flags: 1,
    pos: { x: 30 },
    trail: { {}, { y: 40 } },
}, $FF
```

Here `pos.x` is 30 and `pos.y` keeps its default of 20. The `trail` initializer sets `trail[1].y` to 40. Each level uses the same comma and trailing-comma rules. An empty block keeps all the embedded defaults. The fill byte belongs after the outer closing brace and applies throughout the instance.

### Unions

A union gives several members the same starting offset. Each member starts at offset zero within the union, and the union takes the size of its largest member or unnamed reservation. It adds no automatic alignment.

```as
.union Value
    word .word
    lo   .byte
.end

.struct Packet
    kind    .byte
    payload .res Value
.end

pkt: .res Packet { kind: 1, payload: { word: $1234 } }, $FF
    lda pkt.payload.lo
```

A named union can use `.end` or braces. Reserve it with `.res`, `.ds` or `.fill`, give an existing address its type with `as`, or use it as an embedded field or an array element. `.size(Value)` is two bytes in this example. `pkt.payload.lo` and `pkt.payload.word` have the same address.

An anonymous union uses braces and is allowed only directly inside a `.struct`. Its members are fields of the enclosing struct. Other fields follow the union’s full size, and member names must be distinct from the struct’s other names.

```as
.struct InlinePacket {
    kind .byte
    .union {
        word .word
        lo   .byte
    }
    checksum .byte
}

msg: .res InlinePacket { lo: $56, checksum: $20 }, $FF
    lda msg.lo
```

Select at most one member of each union in an initializer. The optional fill byte covers the whole union if no member is selected, and any bytes the selected member leaves unwritten. For example, on a 6502 `.res Value { word: $1234 }, $FF` writes `34 12`, `.res Value { lo: $56 }, $FF` writes `56 FF`, and `.res Value, $FF` writes `FF FF`. Members cannot declare defaults directly. Selecting an embedded struct member applies that type’s defaults to its omitted fields.

## Conditional assembly

`.if <condition>`, then any number of `.elseif <condition>`, then an optional `.else`. The first branch whose condition is true is assembled, or the `.else` branch when none is. A condition is evaluated only while no branch before it was taken: after a true one, the next conditions aren't read.

```as
.if VERSION == 1
    lda #1
.elseif VERSION == 2
    lda #2
.else
    lda #3
.end

.if (.len(name) > 10) {
    .warning "name is too long"
} .elseif (.len(name) == 0) {
    .error "name is empty"
} .else {
    .log "name is valid"
}
```

A branch not taken isn't assembled, but it's checked: an unknown character is an error (see [Source format](#source-format)), and so is an unknown directive starting a statement, at the start of a line, after a label or after a brace (`.if 0` / `.foobar` / `.end`). `.else` is the last branch: an `.elseif` or a second `.else` after it is an error. Link scripts have the same `.if`.

## Loops

`.repeat <count> [AS <iterator> [FROM <start>]]` repeats a block. `count` is a whole number: `0` skips the block. The iterator counts from `1`, or from `start`.

```as
.repeat 3 AS i
    .db i       ; 01 02 03
.end
.repeat 3 AS i FROM 0
    .db i       ; 00 01 02
.end
```

`.for <item> of <array> [AS <index> [FROM <start>]]` repeats a block for each element of an array. The index counts from `0`, or from `start`: the items always start at the array's first. Over numbers, [`.range()`](#building-an-array) gives the array: `.for x of .range(0, 8, 2)` runs with `x` at 0, 2, 4 and 6.

```as
colours = ["red", "green", "blue"]
.for colour of colours AS idx
    .log idx, colour    ; idx: 0, 1, 2
.end
.for colour of colours AS idx FROM 1
    .log idx, colour    ; idx: 1, 2, 3
.end
```

`start` is a whole number, negative too, from an expression whose symbols are defined before the loop. Without `FROM`, the iterator starts at the value of the [local option](#global-and-local-options) `repeat.start` or `for.start`: `1` and `0` unless changed. `FROM` needs `AS`, and nothing else can end the header: `.repeat 3 AS i, j` and `.repeat 3 FROM 0` are errors.

A loop only generates lines, as if the block were written out once per iteration: it has no scope of its own.

- What the block defines (labels, variables) stays after the loop, and a variable carries over to the next iteration.
- A label written in a block run more than once is defined more than once, which is an error: branch with [anonymous labels](#labels) (`:` and `:-`) instead.
- The iterators (`i`, `colour`, `idx`) are local to the loop, like macro parameters: after it, a symbol of the same name has its previous value again.

`.break` ends the innermost loop it's in, with the iterations left: what follows in its block isn't assembled, but its directives are checked as in a branch not taken. It also ends what it's in within the loop, an `.if` branch for instance. What the iterations already run defined stays, and the iterators get their previous value back, as at the loop's normal end. Anywhere else, at the top level, in a `.proc` out of a loop, in a macro whose body has no loop around it (even if the macro is called from a loop) or in a file included from a loop, it's an error.

```as
.for c of chars
    .if c == 0
        .break
    .end
    .db c
.end
```

## Macros

```as
.macro print str
    ldx #<str
    ldy #>str
    jsr printString
.end

    print welcome
```

A macro name can only be defined once: defining it again is an error.

Plain `.macro name` defines a global macro, even inside a namespace. To define a macro in the current named namespace, write `.macro ::name`:

```as
.namespace prodos
.macro ::QUIT {
    ; macro body
}
    QUIT
.end namespace

    prodos::QUIT
```

After the declaration, a bare call such as `QUIT` looks in the current namespace first and then among global macros. A qualified call such as `prodos::QUIT` selects that macro from anywhere. Different namespaces can each declare their own `::QUIT`. The `::name` declaration requires a named namespace. An explicitly qualified definition such as `.macro prodos::QUIT` still uses the full name for calls, including from inside `prodos`.

Each call has a scope of its own: what the body defines, labels, constants and variables, is the call's. A macro with a label can be called twice, and the label isn't seen out of the call: `jmp loop` after a `wait` is `Undefined symbol 'LOOP'.`, and a symbol of the same name outside keeps its value. The parameters are local to the call too, and hide a symbol of the same name.

```as
.macro wait
loop:   dex             ; each call has its own LOOP
        bne loop
.end

    wait
    wait
```

A namespaced macro's body resolves bare macro names and symbols in the namespace active at its declaration. This applies to both `.macro ::name` and an explicitly qualified declaration. Names written in arguments resolve where the arguments were passed, including when forwarded to another macro. An ordinary `.macro name` reads the symbols around the call, including an outer macro's symbols when it calls another macro.

An assignment in the body makes a variable of the call, and a variable outside with the same name doesn't change. With `count = 1`, `count` is still 1 after a call whose body says `count = count + 1`. `.let` assigns out of the call, in the defining namespace for a namespaced macro or the caller's scope for an ordinary macro. (A [loop](#loops) has no scope, and a [function](#functions)'s `.let` stays in its call.)

`.const` uses that same scope when a macro defines a constant.

The parameters can also be written in parentheses, and the body in braces:

```as
.macro print(str) {
    ldx #<str
    ldy #>str
    jsr printString
}
```

An argument is a value: an expression, evaluated where the macro uses it, in an instruction as in a directive. An argument in `{ }` is text, pasted as is: that's how an addressing mode is passed, as in ca65. `<` and `>` are low and high byte, as in any expression: `setp <addr, >addr`. `#` and a comma in `( )` are not in expressions, so `copy #10, $2001` or `copy ($12,x), $2001` are errors.

```as
.macro copy src, dst
    lda src
    sta dst
.end

    copy {table,x}, $2000   ; lda table,x / sta $2000
    copy {#10}, $2001       ; lda #10 / sta $2001
    copy {($12,x)}, $2002   ; lda ($12,x) / sta $2002
    copy 1+2, $2003         ; lda 3 / sta $2003: `lda src*2` would be lda 6
```

The arguments can also be written in parentheses, the `(` glued to the macro name: `copy({#10}, $2001)`. With a space, the `(` starts the first argument: in `copy (1+2)*3, $2004`, `src` is 9.

An argument can't be empty: `copy 1,` or `m 1,,2` is an error. Empty text is written `{}`.

A parameter can have a default, written `name = value`, as in JavaScript. The parameters with a default come last, after those without one, and an omitted argument is its default: `m 1` gives `y = 2, z = 3` and `m 1, 5` gives `z = 3`, in `.macro m x, y = 2, z = 3`. A default can't be skipped to give a later one: `m 1,,4` is still an error.

```as
.macro box w, h = w, area = w*h
    .db w, h, area
.end

    box 4        ; 4, 4, 16
    box 4, 2     ; 4, 2, 8
```

A default is as if written at the call: it's evaluated where the macro uses it, at each call, so it can be a symbol defined later or one that changes (`x = *` is the address where `x` is used, as with `m *`). It can use the parameters before it, not the ones after it nor its own. Its symbols are resolved inside the macro, so a symbol of the body with the same name takes the place of one outside, as for an argument. A default can't be empty text or an addressing mode (`x = #5` is an error when a call uses it); the rest parameter has none.

A last parameter written `...name` collects the remaining arguments into an array:

```as
.macro struct id, ...fields
    .dw id
    .for f of fields
        .dw f
    .end
.end

    struct $CAFE, $1234, $5678
```

`.exitmacro` (alias `.exitm`) ends the macro's expansion: what follows in its body isn't assembled, but its directives are checked as in a branch not taken. It also ends what it's in within the body, an `.if` branch or a loop, with all its iterations. In a macro called from another one, it ends only the inner one. Anywhere else, at the top level, in a `.proc` or in a file included from a macro, it's an error.

```as
.macro ldax value
    .if value == 0
        lda #0
        tax
        .exitmacro
    .end
    lda #<value
    ldx #>value
.end
```

## Functions

`.function <name>(<parameters>) = <expression>` (alias `.fn`) defines a function, which an expression calls as `name(…)` and which gives the value of its expression. Without the `=`, its body is a block of statements, in `{ }` or up to `.end`, and `.return <expression>` gives the value:

```as
.function screen(col, row) = $0400 + row*40 + col
.function sq(x) = x * x

    sta screen(10, 5)   ; sta $04D2
.repeat 4 AS i FROM 0
    .db sq(i)           ; 00 01 04 09
.end

.function reverse(b) {
    r = 0
    .repeat 8 AS i {
        r = (r << 1) | ((b >> (i - 1)) & 1)
    }
    .return r
}

    .db reverse($0F)    ; F0
```

- **A call** is the name with its `(` glued to it, as a macro's `m(1, 2)`: `screen (10, 5)` is the name followed by an expression, and a function's name without a call is an error (`'screen' is a function: call it, screen(…).`), except as the function [`.map()`](#building-an-array) calls. From another namespace: `gfx::line(2)`. The system functions keep their dot, `.len()`, so they never have the same name.
- **The arguments are values**, evaluated at the call, unlike a macro's: with `.function double(x) = x * 2`, `double(1 + 2)` is 6. There must be as many as there are parameters; `f()` is a call without arguments.
- **A scope per call:** the parameters are local to it, and hide a symbol of the same name. The expression reads the symbols of where the function is defined, with the values they have at the call, and `*` is the address of the call. It doesn't see the parameters and variables of the macro it's called from. Defined in a macro's body, it sees that macro's parameters, with the arguments of the call that defined it: in `.macro m base` / `.function f(x) = base + x`, `m 5` gives a `f(1)` of 6. A parameter of the function hides a macro parameter of the same name, and a rest parameter's element can be chosen by one: `.function f(i) = p[i]`.
- **Defined before its call:** a call above the `.function` line is `Unknown function 'f'.`, in both passes, as `.def()` says.
- **A name like a symbol's:** a function and a symbol (a label, a constant, a variable) can't have the same name (`Symbol 'F' redefined.`), and a function is defined once. In a loop, which [generates lines](#loops), a `.function` is defined again at each iteration: an error. Functions aren't in the symbol file.
- **An error in the expression or the body** is located at the call, with a note at its place in the function: `note: in function f`.

### A function's body

A body only computes its value. It can have:

- assignments, `=` and `.let`: the variables are the call's, even when a symbol outside has the same name. That one is read until the body assigns the name, and doesn't change: with `x = 1`, a body's `x = x + 1` gives 2 at each call, and `x` stays 1;
- `.const` definitions, local to the call;
- `.if` / `.elseif` / `.else`, `.repeat`, `.for` and `.break`;
- `.return <expression>`, which ends the call with that value. What follows isn't run. A body that ends without one is an error (`Function 'f' ends without .return.`), as is a `.return` out of a function;
- `.error`, `.warning`, `.log` and `.assert`.

Anything else is an error when a call runs it: an instruction, a label, a macro call, data, `.org`, `*`, `.segment`, `.equ`, `.option`, `.include`, a `.function`… (`Instruction 'lda' can't be in a function: a function only computes a value.`). The body runs with the [local options](#global-and-local-options) of where the function is defined, as a macro body does, and isn't listed: the listing shows the line calling it.

```as
.function first(list, limit) {
    .for item of list {
        .if item > limit {
            .return item
        }
    }
    .error "nothing above ", limit
}
```

### Recursion

A function can call another, and itself through another or directly: a block's `.if` ends the recursion.

```as
.function fact(n) {
    .if n <= 1 {
        .return 1
    }
    .return n * fact(n - 1)
}
```

How deep a function can call itself is the `.option function.recursion` (default `64`, from `0`, never, to `256`), a [global option](#global-and-local-options): past it, `Function 'f' calls itself more than 64 deep (.option function.recursion).` Calls of other functions and calls one after the other don't count: `inc(inc(x))` is no recursion.

Without parentheses, `.function clearScreen` is an error that says to write [`.proc`](#procedures), what it used to be.

## Procedures

`.proc <name>` … `.end` defines a routine with a scope of its own. You can also write `<name> .proc`, with an optional colon after the name. Put the name on the same line as the directive and give it only once. The alias `.procedure` supports both forms. Either form can use braces for the body.

```as
.proc clearScreen
    ldx #0
loop:               ; not visible outside clearScreen
    sta $0400, x
    dex
    bne loop
    rts
.end

    jsr clearScreen
```

The name is a label of the scope the `.proc` is in: `jsr clearScreen` there, `jsr video::clearScreen` from another namespace when the `.proc` is in `.namespace video`.

What the body defines is the procedure's, and can't be reached from outside: its labels, constants, variables, functions and inner `.proc`s. Neither `jmp loop` after the `.end` nor `jmp clearScreen::loop` works: `Undefined symbol 'LOOP'.`, `Undefined symbol 'CLEARSCREEN::LOOP'.` A symbol of the same name outside is another one, and keeps its value.

The body reads the symbols around it. An assignment in the body, `=` or `.let`, makes a variable of the procedure, even when a symbol outside has the same name: with `count = 1`, `count` is still 1 after a body that says `count = 5` or `.let count = 5`.

`.function` and `.fn` were aliases: they now define [functions](#functions), and without parentheses they are an error that says to write `.proc`.

## Namespaces

Symbols defined inside `.namespace <name>` … `.end namespace` belong to that namespace. Use `<namespace>::<symbol>` to reach them from outside. The default namespace is `global`. A namespace can be reopened by name. [Enums](#enums) and namespaces share the same case-insensitive names, so whichever is declared first owns the name.

```as
.namespace loader
    count = 5
.end namespace

    lda #loader::count
```

## Files

```as
.include "boot/loader.asm"  ; assemble another source file here
.incbin "data/logo.bin"     ; insert a binary file
```

An `.include` or `.incbin` path is relative to the file it is in. In a macro body, it's the file the macro is called from, not the one it's defined in: a macro is text, expanded where it's called (for a macro called in another macro's body, where the outermost one is called).

A file can be included several times: each `.include` assembles it again. A file of definitions (macros, constants) starts with `.once`: an `.include` of it after its `.once` was reached does nothing.

```as
; macros.asm
.once
.macro twice v
    .db v, v
.end
```

## Messages and listing

| Directive                                         | Effect                                                                  |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| `.log` / `.echo` / `.out` `<value> [, <value> …]` | Print the values, separated by tabs                                     |
| `.warning` / `.warn` `<value> [, <value> …]`      | Print a warning                                                         |
| `.error` / `.err` `<value> [, <value> …]`         | Stop the assembly with this error                                       |
| `.assert <condition> [, warn] [, <value> …]`      | Stop the assembly when the condition is false, or only warn: see below  |
| `.list on` / `.list off`                          | Turn the listing off, and back on for the passes the project file lists |
| `.list file = "<name>"`                           | Write the listing of the current file to another file                   |

```as
.log "count = ", count
```

For columns that line up, build each line with `.pad()`: a tab moves to the next multiple of 8, so values of different lengths drift.

```as
.log .pad("#", -4) + .pad("Size", -7) + "Name"
.log .pad(.hex(id), -4) + .pad(.hex(size, 4), -7) + name   ; $02 $0200  WELCOME
```

`.assert` checks a condition in pass 2, when every symbol is known, so it can use labels defined after it. A false condition stops the assembly with the values as the error, `Assertion failed` without any. With `warn` (or `warning`) as its second argument, a word alone in any case, it's a warning and the assembly goes on; `err` (or `error`) is the default. Any other second argument is the start of the message.

```as
.assert end - start <= $100, "the code is ", end - start, " bytes"
.assert .len(name) <= 10, warn, "name is too long"
```

## Assembler settings

| Directive                                      | Effect                                                                                   |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `.cpu 65C02` (aliases `.setcpu`, `.processor`) | Select the [CPU](#selecting-the-cpu)                                                     |
| `.option local.prefix "<char>"`                | Change the prefix of [local labels](#local-labels) (default `:`)                         |
| `.option anon.marker "<char>"`                 | Change the char of [anonymous labels](#anonymous-labels), alone or `-`/`+` (default `:`) |
| `.option listing.case "<case>"`                | How the listing writes the instructions: `upper` (default), `lower` or `source`          |
| `.option listing.data "<mode>"`                | How the listing writes [data and loops](#listing-data): `expand` (default) or `fold`     |
| `.option repeat.start <n>`                     | Where a [`.repeat`](#loops) iterator without `FROM` starts: `0` or `1` (default `1`)     |
| `.option for.start <n>`                        | Where a [`.for`](#loops) index without `FROM` starts: `0` or `1` (default `0`)           |
| `.option function.recursion <n>`               | How deep a [function](#functions) can call itself: `0` to `256` (default `64`)           |
| `.option charmap <function or none>`           | Set a file-local [character map](#character-mapping) (default `none`)                    |

The char is one of `:` `@` `!` `?` `_` `~`, and the two options can have different ones. Elsewhere, the char keeps its meaning: with `anon.marker "!"`, `!x` and `!=` are still operators.

`listing.case` applies to the mnemonics, registers and symbols of the listed instructions: `Sta Screen,x` is listed `STA SCREEN,X`, `sta screen,x`, or with `source` as written. Numbers are listed in hex.

An address is listed on 4 hex digits (`0080`), 6 over $FFFF (`123456`) and 8 over $FFFFFF: the columns are set for 4, and a longer address pushes the rest of its line to the right.

### Listing data

`listing.data` is about the data: `.db`, `.dw`, `.dl` and the other data directives, `.hex`, `.text` and the string directives, `.fill`, `.align` and `.incbin`. With `expand`, every byte is listed, 8 per line, the statement's text on the first line. With `fold`, only the first line is listed, a `…` after its bytes when more follow, and a text longer than 48 chars is cut with a `…`:

```
1004: 05 06 07 08 09 0A 0B 0C  …                  .db $05, $06, $07, $08, $09, $0A, $0B, $0C, $0D…
1018: 00 11 22 33 44 55 66 77  …                  .hex <20 bytes>
```

A `.repeat` or a `.for` is listed as its header, then its lines as they ran, iteration by iteration. With `fold`, a loop that only emits data, one block of it, is listed as one data statement, its header as the text: `.repeat 128 AS idx FROM 0` / `.db (idx % 16) * 16` / `.end` gives one line. A loop that does more (an instruction, an assignment, a `.log`) is listed line by line, its data folded:

```
1000: 00 10 20 30 40 50 60 70  …                  .repeat $80 AS idx FROM $00
```

Instructions are always listed whole.

### Global and local options

The project file's `input.options` (or the `options` given to the `Assembler`) sets the values the source starts with; a value given on the command line (`-O listing.data=fold`, see [README](README.md#command-line)) overrides it. Then `.option` changes a value, and how far the change reaches depends on the kind of option.

**Global options**: `local.prefix`, `anon.marker`, `listing.case`, `listing.data` and `function.recursion`. They are about how the source is read, or how far the assembler goes, so they follow the reading order:

- An option takes effect from the next line on, in the rest of the file and in the files it includes. One set in an included file stays set after the `.include`.
- A macro body keeps the chars of where the macro is defined.
- In a block (`.if`, `.repeat`, …), an option takes effect after the block: its lines are read before they run.

To include a source written for another assembler:

```as
.option local.prefix "@"    ; ca65's cheap local labels
.include "foreign.s"
.option local.prefix ":"
```

**Local options**: `repeat.start`, `for.start` and `charmap`. They affect how the source assembles, so each file decides for itself:

- Each file starts with the loop option values the assembler was given. An included file inherits its includer's active `charmap`.
- An option takes effect from the next statement on, until the end of its file: after an `.include`, the includer's values are back.
- A macro body runs with the values of where the macro is defined, not of where it's called. An `.option` in the body lasts until the end of the call.
- In a block, an option takes effect from the next statement, as the block runs: a `.repeat` after it, in the block, uses it.

```as
; lib.s
.macro table n
    .repeat n AS i
        .db i
    .end
.end

; main.s
.option repeat.start 0
.include "lib.s"        ; lib.s starts with repeat.start 1
    table 3             ; 01 02 03: the start of where table is defined
.repeat 3 AS i          ; back in main.s, repeat.start 0
    .db i               ; 00 01 02
.end
```

To set a local option for the whole project, give it in the project file.

### Selecting the CPU

The CLI has the CPUs `6502`, `65C02`, `65816` (also named `65C816`), `6809` and `RV32I`; a program using the library gives the assembler its own (see [README](README.md#library)). The project file's `input.cpu` selects the one the source starts with (`6502` by default), and `.cpu` changes it for the lines after it. The names are in any case, and an unknown one is an error that lists them: `Unknown CPU name '65802': the CPUs are 6502, 6809, 65816 (65C816), 65C02, ARM_RISC, RV32I.` (the CLI's)

A word alone after `.cpu` is the CPU's name: `.cpu 65C02`, `.cpu rv32i`. Anything else is a string expression giving it: `.cpu "65C02"`, or a symbol in parentheses.

```as
TARGET = "65C02"
.cpu (TARGET)       ; the CPU named by TARGET
.cpu TARGET         ; error: Unknown CPU name 'TARGET': …
```

To choose the CPU depending on a condition, use `.iif()` (or `.if`). The CPU is needed from pass 1 on, so the symbols must be defined before the `.cpu`.

```as
C02 = 1
.cpu .iif(C02, "65C02", "6502")
```

A CPU can have directives of its own, as the 65816 has `.native`. They are known whatever the CPU, so a block not assembled can hold them, and they run only while their CPU is the current one: under another, `.native` is an error, `'.native' is a 65816 directive: the current CPU is 6502.` They take no operand: `.native foo` is `Unexpected 'foo' after '.native': it takes no operand.` What a CPU keeps (the 65816's mode) starts as after reset at each pass, and is kept across `.cpu`: `.cpu 6502` then `.cpu 65816` finds it as it was left.

## System variables

Read-only values, prefixed with a dot glued to the name: `.pc`, not `. pc`.

| Variable                 | Value                                                                       |
| ------------------------ | --------------------------------------------------------------------------- |
| `.pc` (or `*`)           | Current address                                                             |
| `.namespace` / `.ns`     | Current namespace                                                           |
| `.segment`               | Current segment, with `.segment.name`, `.segment.start` and `.segment.size` |
| `.filename`, `.filepath` | Current source file                                                         |
| `.pass`                  | Current assembler pass (`1` or `2`)                                         |

## System functions

A call is the dot, the name and the `(` glued: `.len("AB")`. `.len ("AB")` and `. len("AB")` are errors.

<table>
  <thead>
    <tr>
      <th width="320" align="left">Function</th>
      <th align="left">Returns</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td><code>.len(&lt;array or string&gt;)</code></td>
      <td>Its length</td>
    </tr>
    <tr>
      <td><code>.def(&lt;symbol&gt;)</code>, <code>.undef(&lt;symbol&gt;)</code></td>
      <td><code>1</code> if the symbol, function or macro is defined (<code>.def</code>) or not (<code>.undef</code>) at this point of the source, else <code>0</code>: one defined further down isn't yet. The name is written as is, <code>.def(X)</code>, never evaluated; in a macro, <code>.def(param)</code> checks the name passed. Any other expression gives the name: <code>.def("utils::getKey")</code>, <code>.def((name))</code> for the name held by <code>name</code>.</td>
    </tr>
    <tr>
      <td><code>.label(&lt;name&gt;)</code></td>
      <td>The address of the label with that name</td>
    </tr>
    <tr>
      <td><code>.size(&lt;struct, instance, struct array, or enum&gt;)</code></td>
      <td>The byte size of a <a href="#structs">struct</a> instance, or array (<code>.size(Sprite)</code>, <code>.size(player)</code>, <code>.size(sprites)</code>), or the number of declared <a href="#enums">enum</a> members (<code>.size(Color)</code>).</td>
    </tr>
    <tr>
      <td><code>.has(&lt;object&gt;, &lt;key&gt;)</code></td>
      <td><code>1</code> if the object has the field <code>key</code>, a string, as written (<code>.has(cfg, "kind")</code>), else <code>0</code></td>
    </tr>
    <tr>
      <td><code>.type(&lt;value&gt;)</code></td>
      <td><code>"number"</code>, <code>"string"</code>, <code>"array"</code> or <code>"object"</code></td>
    </tr>
    <tr>
      <td><code>.hex(&lt;value&gt; [, &lt;digits&gt;])</code></td>
      <td>The value as a hexadecimal string, on as many digits as the bytes holding it (2, 4, 6 or 8: <code>.hex($10000)</code> is <code>"$010000"</code>), or at least <code>&lt;digits&gt;</code>: <code>.hex(10, 4)</code> is <code>"$000A"</code>. A negative value gives its two's complement: <code>.hex(-1)</code> is <code>"$FF"</code></td>
    </tr>
    <tr>
      <td><code>.str(&lt;value&gt; [, &lt;radix&gt;])</code></td>
      <td>A number as a string, in <code>radix</code> (10 by default, 2 to 36: <code>.str(255, 16)</code> is <code>"FF"</code>), or a string as is</td>
    </tr>
    <tr>
      <td><code>.pad(&lt;value&gt;, &lt;width&gt; [, &lt;fill&gt;])</code></td>
      <td>The value (string or number) padded with <code>fill</code> (space by default) to <code>width</code> characters: on the left for a positive width, <code>.pad(25, 4)</code> is <code>"  25"</code>, on the right for a negative one, <code>.pad("AB", -4)</code> is <code>"AB  "</code>. A longer value is kept whole</td>
    </tr>
    <tr>
      <td><code>.json(&lt;value&gt;)</code></td>
      <td>The value as a JSON string</td>
    </tr>
    <tr>
      <td><code>.lobyte(&lt;value&gt;)</code>, <code>.hibyte(&lt;value&gt;)</code></td>
      <td>Low byte, high byte</td>
    </tr>
    <tr>
      <td><code>.bankbyte(&lt;value&gt;)</code>, <code>.bkbyte(&lt;value&gt;)</code></td>
      <td>Bank byte, bits 16–23, as unary <code>^</code></td>
    </tr>
    <tr>
      <td><code>.floor(&lt;n&gt;)</code>, <code>.ceil(&lt;n&gt;)</code>, <code>.round(&lt;n&gt;)</code></td>
      <td><code>n</code> rounded down, up, or to the nearest integer</td>
    </tr>
    <tr>
      <td><code>.min(&lt;value&gt;, …)</code></td>
      <td>The smallest of the values. Pass one or more numbers, a single non-empty array of numbers, or a single non-empty <a href="#enums">enum</a> by name.</td>
    </tr>
    <tr>
      <td><code>.max(&lt;value&gt;, …)</code></td>
      <td>The largest of the values. Pass one or more numbers, a single non-empty array of numbers, or a single non-empty <a href="#enums">enum</a> by name.</td>
    </tr>
    <tr>
      <td><code>.iif(&lt;condition&gt;, &lt;then&gt;, &lt;else&gt;)</code></td>
      <td><code>then</code> if the condition is not <code>0</code>, else <code>else</code></td>
    </tr>
    <tr>
      <td><code>.array(&lt;item&gt;, …)</code></td>
      <td>A new array</td>
    </tr>
    <tr>
      <td><code>.push(&lt;array&gt;, &lt;item&gt;, …)</code></td>
      <td>The array, with the items added at the end</td>
    </tr>
    <tr>
      <td><code>.pop(&lt;array&gt;)</code></td>
      <td>The last item, removed from the array</td>
    </tr>
    <tr>
      <td><code>.range(&lt;start&gt;, &lt;count&gt; [, &lt;step&gt;])</code></td>
      <td>An array of <code>count</code> numbers from <code>start</code>, <code>step</code> apart (1 by default): see <a href="#building-an-array">Building an array</a></td>
    </tr>
    <tr>
      <td><code>.map(&lt;array or string&gt;, &lt;function&gt;)</code></td>
      <td>A new array with one result per array element or string code point. See <a href="#building-an-array">Building an array</a>.</td>
    </tr>
    <tr>
      <td><code>.split(&lt;string&gt; [, &lt;separator&gt;])</code></td>
      <td>An array of the parts (separator: space by default)</td>
    </tr>
    <tr>
      <td><code>.join(&lt;array&gt;, &lt;separator&gt;)</code></td>
      <td>A string of the items joined by the separator</td>
    </tr>
  </tbody>
</table>

### Building an array

`.range(<start>, <count> [, <step>])` gives `count` numbers from `start`, `step` apart: `.range(0, 4)` is `[0, 1, 2, 3]`, `.range(1, 3)` is `[1, 2, 3]`, `.range(0, 4, 2)` is `[0, 2, 4, 6]`, `.range(5, 3, -1)` is `[5, 4, 3]`. The second argument is a count, as `.repeat`'s, not an end: the array has that many elements. All three are whole numbers, the count `0` or more (`0` gives `[]`), the step not `0`. A one-character string is its character code, as wherever a number is expected: `.range("0", 10)` gives the codes of the ten digits, `$30` to `$39`.

`.map(<array or string>, <function>)` calls the function with each array element or Unicode code point and returns an array of the results. Each code point is passed as a string. An empty string gives an empty array. Supply the function by name. It can be a previously defined [user function](#functions) such as `row` or a system function with its dot such as `.lobyte`. It must accept one argument.

```as
.fn row(c) = c * 16
.db ... .map(.range(0, 16), row)   ; 00 10 20 … F0

.fn coutChar(c) = c | $80
.db ... .map("HELLO", coutChar), $00   ; C8 C5 CC CC CF 00

addrs = [reset, nmi, irq]
lo: .db ... .map(addrs, .lobyte)   ; a table of addresses, split
hi: .db ... .map(addrs, .hibyte)
```

In a macro, a parameter can give the function, by its name: `table [1, 2], double` or `table list, .hibyte` with `.db ... .map(list, fn)` in the body. An unknown name, a symbol that isn't a function or one that doesn't take one argument is an error, even for an empty array: `.MAP() calls its function with one argument, each element: 'f' takes 2.`

## CPU

tsAsm assembles 65C02 code (WDC's W65C02S: with Rockwell's bit instructions, and `stp` / `wai`), with the usual syntax:

| Addressing mode                     | Example                      |
| ----------------------------------- | ---------------------------- |
| Implied / accumulator               | `inx`, `asl a`               |
| Immediate                           | `lda #$12`                   |
| Zero page / absolute                | `lda $12`, `lda $1234`       |
| Indexed                             | `lda $12,x`, `lda $1234,y`   |
| Indirect                            | `jmp ($1234)`, `lda ($12)`   |
| Indexed indirect / indirect indexed | `lda ($12,x)`, `lda ($12),y` |
| Relative                            | `bne loop`                   |
| Zero page and relative              | `bbr0 $12,loop`              |

The 6502 reads the same syntax, without the 65C02's instructions and modes. On both:

- `asl` alone is `asl a`.
- An operand that doesn't fit is an error, never truncated: an immediate in a byte (`-128..255`), an address in 16 bits, the address in `($12,x)`, `($12),y`, `($12)`, `rmb0 $12` and `bbr0 $12,loop` in the zero page.
- An operand is an indirect mode when its first `(` closes at its end, `($12)` or `($12,x)`, or right before `,y`: `($12),y`. Otherwise its parentheses only group an expression: `lda (2+3)*4` is `lda $14`, `lda (1)+(2),y` is `lda $0003,y`. `lda ($12),x` is an error, not `lda $12,x`: it is most likely a typo for `($12,x)`.
- The same goes for `[`: an operand whose first `[` closes at its end, or right before `,y` or `,x`, is a bracket mode, `[$12]`, `[$12],y`, which neither CPU has: an error. Otherwise it's an expression: `lda [1,2][1]` is `lda $02`, `lda [$12]+1` is an error, as an array plus a number is.

A `.b` or `.w` suffix forces the addressing mode of an address, whatever its value. Without one, an address that fits in the zero page uses it.

- `.b` uses zero page, with the address's low byte: with `X = $1234`, `lda.b X` is `lda $34` (`a5 34`).
- `.w` uses absolute: with `X = $10`, `lda.w X` is `lda $0010` (`ad 10 00`).
- A suffix only applies to an address that can be zero page or absolute: `nop.b`, `lda.w #1` or `lda.b ($10),y` are errors, and so is a form the instruction doesn't have (`jmp.b`, `lda.b $10,y`).

Suffixes work on the 6502, the 65C02 and the 65816, which also has `.l` (see [its addresses](#direct-page-absolute-and-long-addresses)); other CPUs have none.

### 65816

`.cpu 65816` (or `65C816`) selects WDC's W65C816S: the 65C02's instructions and modes, without Rockwell's bit instructions (`rmb0`, `bbr0`…: the 65816 uses their opcodes), and its own:

| Addressing mode                 | Example                                       |
| ------------------------------- | --------------------------------------------- |
| Stack relative                  | `lda $03,s`, `lda ($03,s),y`                  |
| Direct indirect long            | `lda [$12]`, `lda [$12],y`                    |
| Absolute long                   | `lda $123456`, `lda $123456,x`, `jsl $123456` |
| Absolute indirect long          | `jml [$1234]`, also written `jmp [$1234]`     |
| Block move: source, destination | `mvn $01,$02` (`54 02 01`), `mvp #$01,#$02`   |
| 16-bit relative                 | `brl label`, `per label`                      |
| Signature byte                  | `cop #$12`, `cop $12`, `wdm #$12`             |

- `brk` takes a signature byte too, as the 65816 skips one: `brk` alone is `00 00`, `brk #$12` is `00 12`. The same for `cop` and `wdm` without one. On the 6502 and the 65C02, `brk` stays one byte.
- `pea $1234` pushes its operand (`f4 34 12`), and `pei ($12)` the word at `$12`.
- A stack offset, a bank and a signature are bytes: `lda $100,s` → `LDA: the stack offset 256 is out of range ($0..$FF).`
- `brl` and `per` reach any address in their bank: the 65816 adds their 16-bit offset in it, wrapping, so `brl $0000` at `$FF00` is `82 fd 00`. A target in another bank is an error: `Branch target $020000 is in another bank than the instruction at $01FFF0: a 16-bit offset stays in its bank.`

#### Direct page, absolute and long addresses

D (the direct page) and DBR (the data bank) only get their values when the code runs: the assembler never chooses an encoding from them. The size of an address comes from the value written, as on the 6502:

- **`$00`–`$FF`** is direct page (zero page), **`$0100`–`$FFFF`** absolute, **above `$FFFF`** long: `lda $12` is `a5 12`, `lda $1234` `ad 34 12`, `lda $123456` `af 56 34 12`, `sta $7E0000,x` `9f 00 00 7e`. A variable in bank `$7E` read through the data bank is written as its address in the bank (`counter = $2000`), or with `.w`.
- **An instruction without a long form** can't take a long address: `ldx $123456` is `LDX has no long form, and $123456 is over $FFFF: ldx.w takes its low 16 bits, in the data bank.`, and so is `lda $123456,y` (no long `,y`). Over 24 bits is an error: `Address 16777216 is out of range ($0..$FFFFFF).`
- **`.b`** forces direct page and **`.w`** absolute, with the address's low byte or low 16 bits: the writer says it's in the direct page or the data bank. `lda.b $1234` is `a5 34`, `lda.w $7E2000` `ad 00 20`. **`.l`** forces long: `lda.l $12` is `af 12 00 00`. `.l` on an instruction without a long form, or on an operand that isn't an address (`lda.l #$12`), is an error.
- **`jmp` and `jsr`** are absolute, as their target is in the program bank, the one the PC is in: `jmp $8000` is `4c 00 80`. A target in another bank is an error: `JMP $123456 is in another bank than the instruction at $8000: jml reaches it, and jmp.w takes its low 16 bits, in the program bank.` `jml` / `jsl`, or `jmp.l` / `jsr.l`, are long. In a relocatable segment the program bank is only known when it's loaded: `jmp $123456` takes the low 16 bits, `4c 56 34`.
- **A branch** stays in its bank: one whose target is in another is an error, `Branch target $010002 is in another bank than the instruction at $FFFC: a branch stays in its bank.`
- **A symbol defined later** is absolute in pass 1, as on the 6502. If it needs a long address once known, it's an error rather than an instruction growing between the passes: `LDA $123456 needs a long address, but pass 1 made it absolute: a symbol in it is defined after the LDA. Write lda.l, or define the symbol earlier.`

#### Emulation and native mode

The 65816 starts in emulation mode, as after reset, and the assembler follows which mode the code runs in (E):

- **`clc` / `xce`** switches to native mode, **`sec` / `xce`** back to emulation: only this idiom is followed. The `clc` or `sec` must come right before the `xce`, with nothing between them: no label (the CPU could reach the `xce` another way), no data, no `.org` or `.segment`. A comment, a branch not taken, a macro call are fine.
- **Any other `xce`** makes the mode unknown: one with another instruction before it (`rep #$01` too), or nothing, or something between.
- **`.native`** and **`.emulation`** say which mode the code after them runs in: a routine called in native mode starts with `.native`. They set it, whatever it was.
- **In emulation mode**, a `rep` making the accumulator or the index registers 16-bit is an error, as they stay 8 bits there, and so are `.a16` and `.i16`: `REP #$30 can't make the accumulator and the index registers 16-bit in emulation mode: switch to native mode with clc / xce, or say the code runs in it with .native.`
- **While the mode is unknown**, the same `rep`, `.a16` or `.i16` is an error, with a note at the `xce` that made it unknown:

```
main.asm:7:2: error: REP #$30 needs the 65816's mode, unknown since an XCE without clc or sec right before it: set it with clc / xce, sec / xce, .native or .emulation.
main.asm:6:2: note: the mode is unknown after this XCE
```

Each pass starts in emulation mode, and the mode is kept across `.cpu`.

#### Accumulator and index widths

The size of an immediate depends on the width of its register: `lda #$12` is `a9 12` with an 8-bit accumulator, `lda #$1234` is `a9 34 12` with a 16-bit one. The assembler follows both widths, the accumulator's (M) and the index registers' (X):

- **Which immediates:** the accumulator's width for `lda`, `adc`, `sbc`, `and`, `ora`, `eor`, `cmp` and `bit`; the index registers' for `ldx`, `ldy`, `cpx` and `cpy`. The others (`rep`, `sep`, `cop`…) are one byte. A value that doesn't fit is an error, never truncated: `Immediate value 65536 doesn't fit in 2 bytes (-32768..65535).`
- **8 bits** at the start of each pass, as after reset, kept across `.cpu`.
- **`rep #n`** makes the registers whose bit is set 16-bit (`$20` the accumulator, `$10` the index registers), in native mode only (see above); **`sep #n`** makes them 8-bit. Their operand must be known where they are, as the widths after them depend on it: `REP's operand must be known here: define its symbols before the REP, as the widths after it depend on it.`
- **`.a8`, `.a16`, `.i8`, `.i16`** say the width the code after them runs with: a routine called with a 16-bit accumulator starts with `.native` and `.a16`.
- **`sec` / `xce`** and **`.emulation`** make both 8 bits; `clc` / `xce` keeps them; an `xce` the assembler can't follow makes a width that isn't 8 unknown.
- **`plp` and `rti`** pull the flags: in native mode, or while the mode is unknown, both widths are then unknown. In emulation mode they stay 8 bits. An immediate needing an unknown width is an error, with a note at what made it unknown, until a directive or a `sep` / `rep` covering its bit sets it again:

```
main.asm:10:2: error: LDY's immediate needs the index registers' width, unknown since a PLP: set it with .i8 / .i16, or sep / rep.
main.asm:9:2: note: the index registers' width is unknown after this PLP
```

- **`.b` / `.w`** force one immediate's width without changing the state: `lda.w #$12` is `a9 12 00` with an 8-bit accumulator. On an address they keep their meaning, zero page / absolute; on another immediate (`rep.w #$30`) they're an error.
- **Relocatable immediates:** with a 16-bit width, `lda #label` takes the address's offset with a fixup of 2 bytes, and `lda #<label` (`>`, `^`) its byte then `00`, a fixup of 1, as `.dw` does. With 8 bits, `lda #label` is an error, as on the 65C02.
- **The listing** writes the width after each of these immediates: `LDA #$1234 ; A16`, `LDX #$12 ; I8`.

The assembler reads the code in order: a label doesn't change the widths, nor does a `jsr` or a `jsl`. Code reached with other widths says so with the directives.
