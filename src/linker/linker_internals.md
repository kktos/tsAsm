# The linker: how it works

For maintainers. The script language, as a user sees it, is in [linker_script.md](linker_script.md); segments as the assembler declares them, in [REFERENCE.md](../../REFERENCE.md#segments). This file is about the code: `src/linker/linker.class.ts` and `src/linker/directives`.

`Linker` does three jobs in one class (TODO 2.x, "god objects"):

1. **A segment store**, used by the assembler while it assembles (`addSegment`, `useSegment`, `writeBytes`, `addFixup`).
2. **A script interpreter**, `link(script, …)`: it runs a linker script and builds the output image.
3. **The direct linker**, `rawBinaryLink()`: with no script, the segments laid out by address.

## Who calls what

| Caller                                       | Calls                                                                                                   | When                                                       |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `Assembler` constructor (`polyasm.ts`)       | `new Linker(DEFAULT_PC, fileHandler, name => symbolTable.lookupGlobalSymbol(name))`, `maxSize = …`      | Once. The third argument is how a script reads `.symbol()` |
| `Assembler.reset()`                          | `reset()`, then `addConfiguredSegments()`                                                               | At the start of every `assemble()` after the first         |
| `addConfiguredSegments()`                    | `addSegment()` per `input.segments` entry, then `useSegment(first)`                                     | Before pass 1                                              |
| `.segment` directive                         | `addSegment()`                                                                                          | Pass 1 (a definition)                                      |
| `Assembler.assemble()`                       | `addSegment("CODE", { resizable: true })` if there is none, `resetModules()`                            | Between pass 1 and pass 2                                  |
| `Assembler.passOne/passTwo`                  | `resetSegmentPositions()`                                                                               | Start of each pass, and when a pass restarts               |
| `Assembler.useSegment` (`.segment NAME`)     | `useSegment()`                                                                                          | Both passes                                                |
| `Assembler.writeBytes`, instruction emission | `writeBytes()`, `addFixup()`                                                                            | Both passes (fixups are only kept from pass 2, see below)  |
| `.org`, `* =`                                | `checkOrg()`                                                                                            | Both passes                                                |
| `Assembler.link()`                           | `rawBinaryLink(segments?, logger)`                                                                      | No script: `cli/main.ts`, and the library                  |
| `cli/main.ts`                                | `assembler.linker.link(script, output.object.path, logger)`, then writes `result.data` to `result.name` | With a script, `--link true`                               |

The linker is **never** reset between assembling and linking: the script sees the segments exactly as pass 2 left them (`data`, `size`, `relocs`, modules).

## State

| Field                                              | Role                                                                                                                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `segments: Segment[]`                              | Every declared segment, in declaration order. Names are unique                                                                                                  |
| `currentSegment`                                   | Where writes go. `undefined` until the first `useSegment` (the assembler then errors: "No active segment…"). While linking it is the output image, or a section |
| `PC` (`ValueHolder`)                               | The same object as `Assembler.PC` (`this.PC = this.linker.PC`): during assembly, the address; during linking, the **offset in the output**                      |
| `resumePC: Map<Segment, number>`                   | Where a segment's code continues when it is selected again. Cleared at the start of each pass                                                                   |
| `modules: Map<string, Segment[]>`, `currentModule` | Module → its segments, in the order they were first selected. Starts with the implicit `__MAIN__`                                                               |
| `emittedModules`                                   | Modules written by `.WRITE MODULE`, for `.unwritten_modules`                                                                                                    |
| `finalSegment`                                     | The output image, as a pseudo segment: `name` is the file name, `data` its bytes, `size` its limit (`Infinity` unless `FIXED`/`MAX`), `pad`, `resizable`        |
| `linkerSections: Segment[]`                        | What the script writes at a given offset (`.SECTION … AT`, `.WRITE … AT`): applied over the image at the end                                                    |
| `isLittleEndian`                                   | `.ENDIAN`. Exposed as `endianness`, which the data directives read through a callback                                                                           |
| `_maxSize`                                         | `input.linker.maxSize`: 1 to `$1000000`, default `$100000`. Applies with or without a script                                                                    |

### `Segment`

`{ name, start, size, data, resizable, pad, relocatable, emitted, relocs, attrs, banksize? }`.

- `data` is a plain `number[]`. A **fixed** segment (`size > 0`, not `resizable`) is created already `size` long, full of `pad`. A **resizable** one starts empty and grows.
- `resizable` is `true` when no `size` is given (`size === 0`), or when asked for. `size` follows `data.length` on writes (`writeBytes`).
- `relocatable` segments have `start = 0`: they have no address, `PC` there is an offset, and labels are `RelocValue`s (`assembler/reloc-value.class.ts`).
- `attrs`: the definition's unknown keys, lowercased. Only scripts read them.
- `banksize` is present **only when the definition gives one**, so a script can tell `0` from none (`.has(seg, "banksize")`). Valid: `0` or a power of two.
- `emitted` is set by `.WRITE SEGMENT/MODULE`.

## During assembly

### Selecting and writing

- `useSegment(name)`: adds the segment to `currentModule` if it is not in it, saves `PC` of the segment being left in `resumePC`, then sets `PC` to the saved value, or to `start`. Returns the PC.
- `writeBytes(addr, values)`: `offset = addr - active.start`.
    - `offset < 0` → "below segment start".
    - Not `resizable` and the write doesn't fit → "outside fixed segment". The message names the first address past the end.
    - `resizable` → `checkBank` with the new size, then `padTo(data, offset, pad)` if the write is past the end, then the bytes are copied **one at a time** (a spread would pass them as arguments, past V8's limit: TODO 1.76).
- `resetSegmentPositions()`: `resumePC.clear()` and `relocs = []` on every segment. Called at the start of each pass, so pass 2's fixups replace pass 1's (and a restarted pass doesn't duplicate them).
- Data written in pass 1 stays in `data`; pass 2 overwrites it byte for byte. The segment's `size` is therefore pass 1's if it grew, which is why the two passes must produce the same layout.

### Banks

`checkBank(segment, size)` runs when a segment is added and when a resizable one grows. No bank (`banksize` missing or 0), or `size === 0`: nothing. A relocatable segment may not be larger than its bank; a fixed one may not cross a bank boundary (`start` and `start + size - 1` in the same `floor(x / banksize)`). The 65816 **instruction-crosses-bank** check is not here: it is the assembler's (`CPUHandler.bankBits`, `polyasm.ts`).

### Relocatable values and fixups

`addFixup(addr, size, value: RelocValue)` pushes `{ offset: addr - start, size, shift: value.byteShift ?? 0, segment: value.segment, targetOffset: value.offset }` on the **current segment**. The bytes written are the offset itself; the loader adds the target segment's address. `.org`/`* =` in a relocatable segment is an error (`checkOrg`).

### Modules

- Starts with `__MAIN__` (the first module, implicit).
- `addModule(name)`: fails if `__MAIN__` already has segments ("Segments were used before any module was defined"), else drops `__MAIN__`. **This is the known limitation**: with segments in the project file, the first one is selected before the source starts, so `.module` always fails (TODO 2.2).
- `resetModules()` empties every module's segment list between the passes, so pass 2 rebuilds them in order of first use. A segment that was only used in pass 1 never makes it.

## Linking without a script: `rawBinaryLink`

`Assembler.link()` → `rawBinaryLink(segments?, logger)`.

1. Keep segments with `size > 0`; none → `[]`.
2. Any `relocatable` one → error ("needs a linker script to place it").
3. `minStart` / `maxEnd` over those; `maxEnd - minStart > maxSize` → error naming the first and last segments.
4. An image of `maxEnd - minStart` zeros; each segment copied at `start - minStart`, its missing bytes (`i >= data.length`) filled with its `pad`. Where they overlap, **the later one wins**. The gaps stay `0`, not `pad`.
5. With a `logger`, each segment's place is logged (`--- Linker ---`); the assembler's `link()` turns the logger on only when `wannaLogLinker` is set (`options.log.linkerEnabled`).

## Linking with a script: `link(script, outputPath, logger)`

Called once, after assembly. Returns `finalSegment`: the CLI writes `data` to `name`.

### Set-up

A fresh interpreter is built on each call, separate from the assembler's: its own `Parser` (lexer `commentChar = "#"`, which is why `;` isn't a comment there), `PASymbolTable` (the script's variables), `MacroHandler`, `ExpressionEvaluator`, `ErrorLocator`, `NullLister`, and a `Dispatcher`.

- The evaluator's hooks: `resolveSysValue` (the `.pc`, `.segments_list`… variables, below), `findSegment` (`.segment("X")`), `findSourceSymbol` (`.symbol("X")`, the assembler's table), `isMacroDefined`.
- `runtime.option(name)` returns the defaults: a script has no `.option`. `lineLabel` returns `undefined`: its labels aren't a struct's.
- `currentSegment = finalSegment`, `PC = 0`. `outputPath` (`output.object.path`) sets the name, which `.OUTPUT` may replace.
- The script comes through `StreamManager` when there is a file handler (so `.include` works, relative to the script), else straight into the parser.

### The statement loop

One pass, no labels, no instructions. For each token:

| Token            | Does                                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------- |
| EOF              | Pops the token stream (an `.include`'s end fires `endOfStream:<id>`, which closes the file); ends when the stack is empty |
| `.` + identifier | `dispatcher.dispatch()`; unknown → `Syntax error - Unexpected directive`                                                  |
| IDENTIFIER       | A macro name → `expandMacro`; otherwise it is remembered as `currentLabel` (the target of a following `=`)                |
| `=`              | With a `currentLabel`: `AssignDirective` (defines the variable, or reassigns it)                                          |
| anything else    | `Syntax error - Unexpected <type>`                                                                                        |

`statementToken` is the first token of the statement and is what errors are located at (`name = value` counts as one statement, from `name`). Everything is wrapped in a `try`: any `Error` goes through `errorLocator.toAsmError`, so a plain `Error` thrown by `Linker` gets the script's file, line and column, with the `.include`/macro chain.

### Directives (`src/linker/directives`)

Registered in `Dispatcher`. Only `handlePassTwo` does anything: the linker has one pass, so `handlePassOne` is empty everywhere.

| Directive                                                                                                          | Class                               | Notes                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `.OUTPUT "f" [FIXED n [PAD p] \| MAX n]`                                                                           | `OutputDirective` → `setOutputFile` | Rejects a size over `maxSize`. `FIXED`: `size`, `pad`, `resizable = false`. `MAX`: only `size`                           |
| `.WRITE type value [AT off]`                                                                                       | `WriteDirective`                    | See below                                                                                                                |
| `.SECTION name [AT off]`                                                                                           | `SectionDirective`                  | With `AT` → `addLinkerSection`; without → `addInlineSection`                                                             |
| `.ENDIAN BIG\|LITTLE`                                                                                              | `EndianDirective`                   |                                                                                                                          |
| `.INCLUDE "f"`                                                                                                     | `LinkerIncludeDirective`            | Pushes a token stream, needs the stream manager (so a file handler)                                                      |
| `.MACRO`                                                                                                           | `LinkerMacroDirective`              | The assembler's `MacroDirective`, defining in pass 2                                                                     |
| `.IF .FOR .REPEAT .END .LOG .WARNING .ERROR .FILL .ALIGN .BYTE .WORD .LONG .STRING .CSTRING .PSTRING .PSTRINGLONG` | The assembler's own                 | `.FILL` etc. get `runtime.linker.endianness` as a callback, and write through `DirectiveContext.emitbytes` → `emitBytes` |
| `=`                                                                                                                | `AssignDirective`                   |                                                                                                                          |

`.WRITE` reads the type word, then the value tokens: they run to the end of the **line**, or to an `AT` outside brackets/parentheses (`getValueTokens`), so `BYTE(x)` and `BYTE x` are the same. `BYTE`/`WORD`/`LONG` values must not be a `RelocValue` (`notRelocatable`) and are range-checked (`0..255`, `0..65535`, `0..4294967295`). Then `emitX(value, offset?)`.

### Writing into the image: `write(bytes, offset?)`

- **No offset**: `checkOffset(segment.start + segment.data.length, bytes.length)`, then the bytes are appended to the **current segment**'s `data` and `PC += length`. (The current segment is the image, or a section, see below.)
- **With `AT offset`**: `checkOffset`, then `linkerSections.push({ name: "", start: offset, data: bytes })`; `PC` doesn't move.
- `checkOffset(offset, length)`: negative → error; `offset + length > maxSize` → "past the linker's maxSize". **It does not check a `FIXED` size**: that is done at the end.
- `emitSegment(name)`: `segmentBytes(seg)` is `data`, padded with `pad` up to `size` if the segment is not resizable. Marks `emitted`. A segment can be written several times: each write appends a copy.
- `emitModule(name)`: the concatenation of `segmentBytes` of the module's segments, in order of first use. Marks each `emitted`, and the module in `emittedModules`.

### Sections

- `.SECTION NAME AT off` → `addLinkerSection`: a new `Segment { name, start: off, data: [] }` is pushed on `linkerSections` and becomes `currentSegment`; `PC = off`. Everything written next is appended to **that** section's `data`, so `PC` keeps counting offsets of the output. (It rejects a name that is a segment's: the check looks for `findSegment(name)`, not for another section with the same name, so two sections may share a name.)
- `.SECTION NAME` (no `AT`) → `addInlineSection`: `currentSegment = finalSegment` and `PC = finalSegment.data.length`. The name is ignored.
- Both `.WRITE … AT` and `.SECTION … AT` end up in `linkerSections`; they are applied **in the order they were created**, the later over the earlier.

### The end of `link()`

```
output = finalSegment.data
if the output is not resizable (FIXED):  padTo(output, size, pad)
for section in linkerSections (in order):
    padTo(output, section.start, pad)          # grows the output up to the section
    output.splice(section.start, section.data.length, ...section.data)
if output.length > finalSegment.size: error "Output file is too large…"
```

So: a `FIXED` size is reached by padding with `pad`; a section past the end extends the output with `pad` (`0` when there is no `FIXED … PAD`); and a `FIXED` image that is too large is only detected **here**, after everything is written. A `MAX n` image is `resizable` with `size = n`: nothing pads it, and the same last check fails when it is longer than `n`. Without `.OUTPUT FIXED/MAX`, `size` is `Infinity`, bounded only by `maxSize` through `checkOffset`.

(`splice(…, ...section.data)` spreads its arguments: a very large section could hit V8's argument limit, as the write once did. `write()` pushes byte by byte for that reason; the final apply doesn't.)

### System variables: `resolveSysValue`

`.pc` (`PC.value`), `.segment` (`currentSegment`), `.filename` (stream's, else output's), `.image_end` (the length written so far if resizable, else `size`), `.modules_list` and `.unwritten_modules` (`{ name, segments, size }`; `size` is the sum of the segments' `size`), `.segments_list`, `.unwritten_segments` (`!emitted`). Anything else → `Unknown system variable`. Segments are given **as the objects themselves**, not copies: a script reads their `relocs`, `attrs`, `data`…. The expression evaluator reads fields by name (hence `r.targetOffset`) and `.has(obj, "key")` tests for one.

## Errors

- In `Linker`, `throw new Error(msg)` with no location: `link()`'s `catch` locates it at the statement (`statementToken`). Messages say what is wrong, never "on line N". The segment ones are also raised during assembly, where the assembler locates them the same way.
- Where a token is at hand (directive classes, `resolveSysValue`), `AsmError.at(msg, token)`.
- Errors after the loop (the padding, the final size check) are located at no statement: `statementToken` is cleared first.
- Warnings: `runtime.warn()` → `logger.warn(errorLocator.warning(…))`.

## Listing

`link()` logs `--- Linker Begin ---`, the script's `.LOG`s, `OUTPUT FILE: <name>`, `--- Linker End ---` to the `logger` it is given. The CLI makes that logger `enabled` only when `output.listing.linker` is `true`. `rawBinaryLink`'s `--- Linker ---` lines follow the same switch through `Assembler.link()`.

## Tests

- `src/linker/linker.class.test.ts`: the `Linker` class directly: segments, banks, writes, `rawBinaryLink`, scripts.
- `src/linker/tests/`: `assign`, `for`, `section` directives, and error locations in a script.
- `src/tests/linker.*.test.ts`: the listing, `maxSize`, `.symbol()`.
- `src/tests/cli/cli.conf.test.ts`: the project file's linker settings.
- One skipped test: the old hybrid `SEGMENTS` variable (TODO 2.2).

## Things to know before changing it

- **Two passes share the linker.** Anything you add to the segment state has to be reset in `resetSegmentPositions()` (per pass) or `reset()` (per `assemble()`), or the second pass / a second `assemble()` sees the first one's.
- **`link()` is not idempotent**: it appends to `finalSegment`, `linkerSections` and `segments[*].emitted`. Linking twice on the same assembly doubles the output. Re-assembling (`reset()`) clears it.
- **The script's evaluator is not the assembler's**: `.symbol()`, `.segment()` and the system variables exist only there, and the assembler has no `.pc` in this sense (its `PC` is an address).
- **`finalSegment` is a pseudo segment** so `write()` and the data directives can treat the image like any segment; keep that in mind before special-casing `currentSegment`.
- **Relocation is not resolved here**: the linker only records `relocs` and lets the script write them (see `lib/omf.linker.asm`). There is no relocating link step in TS.
- Adding a directive: a class in `src/linker/directives`, registered in `Dispatcher`; its tests in `src/linker/tests`; the table in [linker_script.md](linker_script.md); and the VS Code grammar for `.linker.asm` (`src/vscode/grammar.ts`) if it is a new keyword.
