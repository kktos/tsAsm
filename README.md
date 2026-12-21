# tsAsm

A multi-cpu assembler written in TypeScript, usable as a command-line tool or as a library.

Features include macros, conditional assembly, loops, namespaces, procedures, segments, YAML/JSON data blocks, and a linker scripting language.

The complete syntax is documented in **[REFERENCE.md](REFERENCE.md)**.

## Installation

```shell
git clone https://github.com/kktos/tsAsm.git
cd tsAsm
pnpm install
pnpm build
```

The build produces the command-line tool `dist/tsasm` and the library bundle `dist/libtsasm.js`.
`dist/tsasm` is a single file that only needs Node.js.

tsAsm uses `MAIN.SUB.COMP` in `package.json`. `MAIN` is currently `2`. Each new feature increments `SUB` and resets `COMP` to `0`. The `build`, `build:cli`, and `build:lib` commands increment `COMP` before compiling, for example from `2.2.0` to `2.2.1`. `pnpm version:bump` increments `COMP` on its own.

To run it as a `tsasm` command from any directory (macOS, Linux or Windows):

```shell
pnpm install:cli
```

This links the command into npm's global bin directory, which is normally in your `PATH`; use `pnpm install:cli --dir <directory>` to pick another one. As it is a link to `dist/tsasm`, a new build is picked up without reinstalling. `pnpm uninstall:cli` removes it.

## Command line

```shell
node dist/tsasm <project-file> [--link true|false] [-O <option>=<value>]… [-D <symbol>=<value>]…
```

| Option                       | Description                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `<project-file>`             | Project configuration file (YAML). Required.                                            |
| `-l`, `--link <true\|false>` | Run the final linking stage and write the output file (default: `true`).                |
| `-O <option>=<value>`        | Set a [`.option`](REFERENCE.md#assembler-settings) value for this run. Can be repeated. |
| `--<option> <value>`         | The same, also written `--<option>=<value>`.                                            |
| `-D <symbol>=<value>`        | Define a constant for this run, over the project file's `input.symbols`. Repeatable.    |
| `-h`, `--help`               | Show the CLI name, version, and available options.                                      |
| `-v`, `--version`            | Print the CLI name and version and exit.                                                |

A `.option` value given on the command line overrides the project file's `input.options`, for one run: `tsasm proj.yaml -O listing.data=expand`, `tsasm proj.yaml --listing.data expand`. A `.option` in the source still applies after it. Each option has a short name: `-O ld=expand`, `--ld expand`.

A symbol given with `-D` replaces the project file's, whatever its case, for one run: `tsasm conan.yaml -D DISK_KB=140`. Its value is read as in the project file, as YAML: `140`, `'$8C'` (quoted for the shell), `conan` (a string), `[1, 2]`. Messages and the symbol file say it's defined on the `command line`.

| Option               | Short name |
| -------------------- | ---------- |
| `local.prefix`       | `lp`       |
| `anon.marker`        | `am`       |
| `listing.case`       | `lc`       |
| `listing.data`       | `ld`       |
| `repeat.start`       | `rs`       |
| `for.start`          | `fs`       |
| `function.recursion` | `fr`       |

An unknown option, a wrong value or an option given twice is an error.

### A first project

`hello.asm`:

```as
COUT = $FDED
.function coutChar(c) = c | $80

	ldx #0
loop:
	lda message, x
	beq done
	jsr COUT
	inx
	bra loop
done:
	rts

message:
	.db ... .map("HELLO", coutChar), $00
```

`project.yaml`:

```yaml
input:
    cpu: 65C02
    source: hello.asm
    segments:
        - { name: CODE, start: 0x0800, size: 0, resizable: true }

output:
    object:
        path: hello.bin
    listing:
        pass2: true
    symbols:
        enabled: true
```

Run it from the project's directory:

```shell
node path/to/tsAsm/dist/tsasm project.yaml
```

This writes `hello.bin` (the machine code), `hello.asm.lst` (the listing) and `hello.asm.sym` (the symbols).

### Project file

| Key                    | Description                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `input.source`         | Main source file. Required.                                                                                                                                                                                                                                                                                                                                                                                                               |
| `input.cpu`            | The CPU the source starts with, `6502` by default: `65C02`. `.cpu` can switch to any CPU the CLI has: `6502`, `65C02`, `65816` (or `65C816`), `6809`, `RV32I`.                                                                                                                                                                                                                                                                            |
| `input.segments`       | List of segments: `name`, `start`, `size`, and optionally `pad`, `resizable` and `banksize` (see [segments](REFERENCE.md#segments)). A relocatable one has `relocatable: true` (or `reloc: true`), no `start`, and grows without a `size`. Any other key is an [attribute](REFERENCE.md#segments), a number or a string, for the linker script. The first one is selected at the start.                                                   |
| `input.options`        | The [`.option`](REFERENCE.md#assembler-settings) values the source starts with: `local.prefix`, `anon.marker`, `listing.case`, `listing.data`, `repeat.start`, `for.start`, `function.recursion`, e.g. `{ local.prefix: "@" }`. The local ones, `repeat.start` and `for.start`, are also what each included file starts with: see [global and local options](REFERENCE.md#global-and-local-options). The library takes them as `options`. |
| `input.symbols`        | Constants the source starts with, as `.equ` defines them: `{ DISK_KB: 800 }`. See [project symbols](#project-symbols). The library takes them as `symbols`.                                                                                                                                                                                                                                                                               |
| `input.linker.maxSize` | The largest output file, in bytes, with or without a linker script: from 1 to `0x1000000` (16 MB), default `0x100000` (1 MB). Without a script, the output runs from the lowest segment to the highest, its gaps filled with zeros: past this size, linking is an error. The library takes it as `linker: { maxSize }`.                                                                                                                   |
| `output.object.path`   | Output file for the assembled code, without a linker script. With one, the script names the file with `.OUTPUT` and this is an error.                                                                                                                                                                                                                                                                                                     |
| `output.linker.script` | Linker script to use instead of writing the segments directly (see [linker_script.md](src/linker/linker_script.md)), named `*.linker.asm` for the VS Code extension.                                                                                                                                                                                                                                                                      |
| `output.listing`       | What the listing lists, each `true` or `false`: `pass1`, `pass2` (what's usually wanted), and `linker`, the linking: the linker script's report and `.log`s, or without a script each segment's place in the output. The file, `path`, is written when one of them is `true`: a listing that lists nothing is a warning.                                                                                                                  |
| `output.symbols`       | `enabled` and `path` of the symbol file (YAML): see [symbol file](#symbol-file).                                                                                                                                                                                                                                                                                                                                                          |
| `output.segments`      | `enabled` and `path` of the segment map file (YAML).                                                                                                                                                                                                                                                                                                                                                                                      |

Paths are relative to the project file. Missing output directories are created.

### Project symbols

`input.symbols` defines constants the source starts with, in the global namespace, as `.equ` does: build settings, such as a disk's size, that would otherwise need a source file of their own. A value is a number (`800`, `$320`, `0x320`), a string, an array or an object; a boolean is 1 or 0. A name is a global symbol's: `gfx::TILES` is an error. The source can't define them again (`Can't redefine constant 'DISK_KB'.`, with a note at the project file), and the linker script reads them with `.symbol()`. `-D` on the command line overrides them.

```yaml
input:
    source: src/main.asm
    symbols:
        DISK_KB: 800
```

### Symbol file

The symbols by namespace: `global` for the default one, a namespace's metadata after its name. A symbol's line gives its kind (`var` for `=`, `.let` and `.define`, `const` for `.equ` and `.const`, `label`), its type (`number`, `string`, `array` or `object`; a label is a `number`, or `reloc` in a relocatable segment, its value its segment and offset: `CODE+$0012`), its value (in hex on as many digits as the bytes holding it: `$28`, `$0400`, `$010000`) and where it's defined, at its name:

```yaml
GFX [BASE=8192]:
    W: const number = $28 ;hello.asm:15:1
global:
    COUNTER: var number = $02 ;hello.asm:3:1
    SCREEN: const number = $0400 ;hello.asm:1:1
    SPRITES: var object = {"x":1} ;hello.asm:4:9
    START: label number = $0800 ;hello.asm:7:1
    START.LOOP: label number = $0800 ;hello.asm:8:1
    PRINT: label reloc = CODE+$0012 ;lib.asm:4:1
```

A constant of the project file's `input.symbols` is located at the project file, without a line (`DISK_KB: const number = $0320 ;conan.yaml`), one given with `-D` at `command line`. A variable has its last value, and the place it was last assigned. A `.proc`'s symbols follow its name, as local labels do: `CLEAR.LOOP`. The symbols of a macro call are left out.

### Formatting

```shell
node dist/tsasm fmt <project-file> [--check | --init]
```

Lays out the project's files in columns, as the [VS Code extension](editors/vscode/README.md#formatting) does, with the same code: a label at the line's start, the mnemonic, directive or macro call in the opcode column, its operand in the operand column, a comment ending the line in the comment column, a block's body indented. Only the whitespace between these fields changes.

- **Which files:** the files the project reads statements from: the project is assembled, without linking or writing anything, as the extension does, for its CPU and its macros, those of its includes too. The data a `.define … from` reads and the linker script are left out. A project that doesn't assemble isn't formatted.
- **The settings:** the files' `.editorconfig` keys, each required, from any section matching the file; there's no default, so the extension and the command line, whatever their versions, lay a file out the same way:

    ```ini
    [*.{asm,inc}]
    indent_style = tab           # or space
    tab_width = 4                # with spaces, indent_size
    tsasm_opcode_column = 8
    tsasm_operand_column = 16
    tsasm_comment_column = 40
    tsasm_indent_blocks = true
    ```

    A file that lacks one is an error, naming the keys; a bad value too, at its `.editorconfig`'s line.

- **`--init`** adds the keys the files lack, with the values above, to the `.editorconfig` beside the project file (created if needed): a section at its end, its glob the files' extensions. It refuses when that section would change a file's settings (a later section overrides an earlier one) or a closer `.editorconfig` would hide it: those keys are yours to write.
- **`--check`** writes nothing: it lists each file not formatted at its first line that would change (`src/main.asm:12: not formatted`), and exits with 1, for CI.
- A file is written only when it changes, its line endings and its byte order mark kept. A project file named `fmt` is `./fmt`: `tsasm ./fmt`.

## Library

The package doesn't export the CPU handlers yet, so for now import the TypeScript sources directly:

```ts
import { readFileSync } from "node:fs";
import { Assembler } from "./tsAsm/src/assembler/polyasm";
import { Cpu65C02Handler } from "./tsAsm/src/cpu/cpu65c02.class";

const fileHandler = {
	fullpath: "",
	filename: "",
	// used by .include
	readSourceFile: (filename: string) => readFileSync(filename, "utf-8"),
	// used by .incbin
	readBinaryFile: (filename: string) => Array.from(readFileSync(filename)),
};

const assembler = new Assembler(new Cpu65C02Handler(), fileHandler, {
	segments: [{ name: "CODE", start: 0x0800, size: 0, resizable: true }],
});

assembler.assemble(`
	lda #$41
	jsr $FDED
	rts
`);

const bytes = assembler.link(); // [0xa9, 0x41, 0x20, 0xed, 0xfd, 0x60]
```

The first argument is the CPUs the source can use: one handler, or an array. `.cpu` only switches to these, by their `cpuType`, in any case, and an unknown name is an error that lists them. The source starts with the first one, or with the one the `cpu` option names:

```ts
const assembler = new Assembler([new Cpu6502Handler(), new Cpu65C02Handler()], fileHandler, { cpu: "65C02" });
```

The constants the source starts with are the `symbols` option, as a project file's `input.symbols`: `{ symbols: { DISK_KB: 800 } }`. `symbolSource(name)` tells where each is defined, for messages and the symbol file (the CLI gives the project file's name, or `command line`); without it, they have no place. A name or a value that can't be a symbol's makes the constructor throw.

A handler gives the width of its address bus, `addressBits` (16 on the 6502, 32 on the RV32I): the PC stays in `0` to `2 ** addressBits - 1`. A handler whose PC doesn't carry into the next bank gives `bankBits`, the PC's width in its bank (16 for the 65816): an instruction whose bytes cross a bank is then an error, data isn't. A handler can give other names for its CPU, `aliases` (`65C816` for the 65816), which `.cpu` and the `cpu` option take as its `cpuType`; a name can't be another CPU's. A handler can bring its own directives (`CPUHandler.directives`, by upper-case name), which run only while it is the current CPU and take no operand; a name can't be a general directive's (the constructor throws). A handler keeping state gets `resetState()`, called at the start of each pass for every CPU given, as the same handlers are used for each pass and each `assemble()`. `resolveAddressingMode` is called once per pass for each instruction, in order, with an `InstructionContext`: `previous`, the instruction right before when nothing came between them (no label, no data, no PC moved), and `site()`, where the instruction is, for a note in a later error. The 65816 follows `clc` / `xce` with it. A `ModeInfo` can give `listing`, a comment the listing writes after the instruction: the 65816's `A16`. A handler can describe its instructions, `describeInstruction(mnemonic)`: each way to write one (`InstructionForm`), its addressing mode, its operands (`$12,X`), its opcode bytes (the 6809's page prefix first; the RV32I's fields instead) and its size, least and most; the VS Code extension shows them in a mnemonic's hover.

When the source has an error, `assemble()` throws an `AsmError` (`src/utils/error.utils.ts`): `message` says what is wrong, `location` where (`{ file, line, column }`), and `format()` gives `file:line:column: error: message`, followed by the source line with a caret under the column. In a macro body, the location is the body line, in the file the macro is defined in, and `macroStack` lists the calls it comes from (innermost first). In an included file, `includeStack` lists the `.include` directives it was reached through (innermost first), shown as `included from file:line:column` lines; for an `.include` in a macro body, its place in the macro's file is followed by the macro calls that led there (with `macro` set), shown as `in macro M, called at file:line:column` lines. `notes` are the other places the error is about, each with its own `includeStack`: a redefinition has a `first defined here` note (for a definition in a macro body, at its line in the macro's file, with the macro calls first in its `includeStack`). Warnings go to the logger as `AsmError`s too, located the same way, with `severity` set to `"warning"`. A linker script's errors (`assembler.linker.link(script, …)`) are `AsmError`s too, located the same way in the script.

```ts
try {
	assembler.assemble(source);
} catch (e) {
	if (e instanceof AsmError) console.error(e.format()); // main.asm:3:7: error: …
}
```

To know what each name refers to, as an editor does to go to a definition, pass `onSymbolReference` in the options. Pass 2 calls it for each name it resolves, a symbol, a local or anonymous label, a function, a macro call, a variable's assignment but its last (its definition), with `at`, where the name is written, and `symbol`, what it refers to (`SymbolInfo`: `name`, `namespace`, `kind`, `value`, a macro's or a function's `parameters`, and `site`, where it's defined). A name assembled more than once, in a macro body or a loop, is reported each time, and can refer to another symbol each time. Once the assembly succeeded, it's called for each symbol, macro and anonymous label defined, with `definition: true`. Places are located as errors are: in a macro body, at its line in the macro's file.

```ts
const assembler = new Assembler(cpu, fileHandler, {
	onSymbolReference: ({ at, definition, symbol }) => {
		// main.asm:12:6 label START.LOOP, defined at main.asm:9
		const { file, line } = symbol.site.location;
		if (!definition) console.log(`${at.file}:${at.line}:${at.column} ${symbol.kind} ${symbol.name}, defined at ${file}:${line}`);
	},
});
```

To know each line's address, as an editor does to show it beside the line, pass `onEmit`. Pass 2 calls it for each statement that writes bytes, an instruction or a data directive, with `site`, where the statement is (its `location`, and in `includeStack` the macro calls and `.include` directives that led there), `address`, where its bytes go (a relocatable segment's offset, `CODE+$0012`, as a `RelocValue`), and `bytes`. A statement in a loop or a macro body is reported each time it's assembled.

To show a line's listing, pass `onListing`. Pass 2 calls it for each line of the listing, as the CLI writes it with `log.pass2Enabled`, whatever the logger's settings, with its `text` and `site`, the statement that listed it, located as `onEmit`'s (none for a line listed before the first statement). A loop that `.option listing.data "fold"` folds into one line is tied to its header. It goes through the logger's `tap`, told each message written, the logger enabled or not, which the assembler sets for pass 2.

To show the code not assembled, pass `onStatement`. Pass 2 calls it for each statement it reads, with its site, located as `onEmit`'s: a line no statement starts on was skipped (an `.if` branch not taken, a macro or a function never called), unless it's part of a statement's block (an `.end`, a `.define`'s text). A statement in a loop or a macro body is told each time it's read, a function's body each time it runs.

To show what includes what, pass `onInclude`. Pass 2 calls it for each `.include` that enters its file, with the `file` read, as the assembler names it (relative to the source's directory), and the directive's `site`: its file (`undefined` for the source) and line, in a macro body the line in the macro's file. A file skipped by its `.once` is not told.

To use `.define` blocks, pass the data processors in the options, for example:

```ts
import { load } from "js-yaml";

const assembler = new Assembler(cpu, fileHandler, {
	rawDataProcessors: {
		default: "YAML",
		map: new Map([
			["YAML", (text) => load(text)],
			["JSON", (text) => JSON.parse(text)],
		]),
	},
});
```

## VS Code

[editors/vscode](editors/vscode) is an extension for VS Code: syntax colouring, from the grammar and from the assembly, the projects' errors and warnings in the Problems panel, the code not assembled faded, Cmd+click on a name to go to its definition, a hover telling its value, its references, the include trees, its uses highlighted in the file, each line's address, a mnemonic's forms and opcodes, the listing beside a file, completion and signature help, F2 to rename it, folding by blocks, the outline and Cmd+T, formatting in columns, and Cmd+click on the path of an `.include`, `.incbin` or `.define … from` to open its file. Its README says how to build and install it.

## Development

```shell
pnpm test       # unit tests
pnpm check      # type check
pnpm lint:ci    # lint
```

## License

MIT
