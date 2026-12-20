# tsAsm — what's left to do

Gathered on 2026-10-22/23 while fixing the code review (`tsAsm-code-review.md`, PRs #30–#68).
Every repro below was re-checked on the code of #68.
What is done is in `CHANGELOG.md`. How we work (PR rules, design rules, commands) is in `CLAUDE.md`.

## 1. Bugs

### 1.31 A `{ }` block in a block closed by `.end`

`.macro m` / `.repeat 2 {` / `nop` / `}` / `.end` / `m` → `Missing .END for the .MACRO block.` Same with `.proc f {`, and in an `.if` / `.elseif` / `.else` branch: `.if 0` / `.repeat 2 {` / `nop` / `}` / `.end` → `Missing .END for the .IF block.` It works in a `.macro m { … }` body, and with the `.end` form of the inner block.

### 1.37 Fractions truncated silently

`/` gives fractions (`7 / 2` is `3.5`), and where a whole number is needed they are truncated without a word: `lda #7/2` → `a9 03`, `.dw 1000/3` → `4d 01`, `.org $1000 + 1/2` is accepted, `.if 1/2` is true. `.repeat 5/2` already says `isn't a whole number`, and `l[3/2]` gives `Unexpected value type undefined.` Error or warning, and what `.if` does with a fraction: decision needed (recommended: an error, as `.repeat` does). See 3.6.

### 1.41 A macro's or a function's labels end the caller's local label scope

`start:` / `:l nop` / `m` / `jmp :l`, with `.macro m` / `lbl: nop` / `.end` → `Undefined local label ':l' in scope 'LBL'`, though `LBL` is local to the macro call. Same with a label in a `.proc` body: a `:l` before `.proc f` / `x: rts` / `.end` isn't found after it (that one may be wanted: decide).

### 1.47 Unknown directives in other blocks not assembled

Since #150, a branch of `.if` not taken rejects an unknown directive starting a statement. Other blocks that aren't assembled still don't: `.repeat 0` / `.foobar` / `.end` and a macro never called with `.foobar` in its body assemble. In a branch not taken, a label without a colon before the directive isn't seen as a statement start (`lbl .foobar` passes, `lbl: .foobar` doesn't): telling it from an instruction's operand (`jmp .pc`) needs the CPU's mnemonics and the macros.

### 1.61 A braced `.if` in a keyword block

`.macro m` / `.if 1 { .db 0 }` / `.db 1` / `.end` → `Missing .END for the .MACRO block.`, same in a `.for` … `.end`. Reading the block, `getKeywordBlock` counts the `.if` as a block that needs its own `.end`, though its `{ }` already ended it. Found with `.exitmacro`.

### 1.62 A call in a loop header listed with a space

`.repeat sq(2) AS i` is listed `.repeat sq ($02) AS i`, and `.repeat .lobyte(2) AS i` is listed `.repeat . lobyte ($02) AS i`: `tokensText` spaces the tokens of a call, its dot and its `(`. Found with 4.8.

### 1.63 A `.macro` / `.function` definition listed in quotes

`.function sq(x) = x * x` is listed `.function "sq(x) = x * x"`, and `.macro m a` as `.macro "m(A)"`: the lister quotes the text it's given, as `.option`'s was (1.58). Found with 4.8.

### 1.64 A function's body is only read when it's called

`.function f(x) = x +* 2` or a body with `.retrun x` is an error only where `f` is called: a function never called, in a library, keeps its typo. The one-line form's expression could be parsed at the definition, without evaluating it, and a block's statements checked as a branch not taken is (`Parser.checkDirectives`). Found with 4.8.

### 1.66 A 6809 or RV32I branch to a fixed address in a relocatable segment

In a relocatable segment, the instruction's PC is its offset there: a branch to a fixed address is computed from it, silently. `.segment CODE { reloc: true }` / `nop` / `bra $10` → `12 20 0D` on the 6809; `beq x0, x0, $10` the same on the RV32I. The 65xx reads its branch targets with `OperandReader.branchTarget` since #181, which rejects them (`A branch from relocatable segment 'CODE' can't reach $10: …`); the other CPUs should too. Their operands don't take relocatable values (`the 6809's operands can't take one`): fixups for them would follow, RV32I's with `%hi` / `%lo` (2.1). Found with 4.19.

### 1.70 A label alone before an included file's assignment

`start:` / `.include "c.asm"`, with `c.asm` starting with `count = 3` → `c.asm:1:1: error: Syntax error - (Unknown opcode?) Unexpected label 'COUNT' after START`. `start:` / `count = 3` in one file assembles. Found with 4.28.

### 1.72 The 6809's `LBRA` and `LBSR` on page 2

`LBRA` and `LBSR` are in the 6809's page 2 with 3 bytes, but they're page 1 opcodes (`16`, `17`), 3 bytes: `.org $1000` / `lbra $1010` / `nop` → `10 16 00 0D 12`, four bytes with a page prefix, the offset computed for three. Found with 4.34.

### 1.75 A string as a condition

`.if` takes any value as JavaScript does (`Boolean(value)`): a string is true unless it's empty, so `.if "\x00"` is true, though a one-character string used as a number is its character code (#149), here 0, and `.if "AB"` is true, though a longer string is never a number. `.iif("A", 1, 2)` → `First argument to .IIF() must be a number.`: `.iif` doesn't convert a one-character string. How a condition reads a string, and an array or an object, to decide: as a number (recommended: a one-character string its code, anything else an error), or as true when not empty. Found with 1.74.

### 1.79 An `.align` of 2 GB or more

The padding is computed with a bit mask, `(PC + boundary - 1) & ~(boundary - 1)`, and JavaScript's `&` and `~` work on signed 32-bit numbers: from `$80000000`, a boundary gives a wrong address. On RV32I, `.db 1` / `.align $80000000` / `end:` → `Phase error: label 'END' is $80000000 in pass 1 but $1001 in pass 2.`, and the same at `$7FFFFFF0`, where it would pad 15 bytes; `.align $100000000` the same, `END` being `$00` in pass 1. To fix: the padding computed with arithmetic, not bits. Found with 1.78.

### 1.81 A macro call's variable has its pass-1 value in pass 2

A call's variables are its own, but in pass 2 the body reads the value its variable got in pass 1, not the caller's symbol it should read until it assigns the name: `count = 1` / `.macro m` / `count = count + 1` / `.db count` / `.end` / `m` → `03`, where a function's body gives 2 (REFERENCE.md says so for functions); `.db count` before `count = 5` in the body → `05`, not `01`. `count` stays 1 after the call, as it should. Found with 5.1.

### 1.83 A `.proc`'s variable has its pass-1 value in pass 2

As in a macro call (1.81): the body should read the symbol outside until it assigns the name, but in pass 2 it reads the value its own variable got in pass 1. `count = 1` / `.proc f` / `.db count` / `count = 5` / `.end` → `05`, not `01`. `count` stays 1 after the `.end`, as it should. Found with 5.4.

### 1.84 `.type()` of an object is "unknown"

REFERENCE.md says `.type()` gives `"number"`, `"string"`, `"array"` or `"object"`, but an object gives `"unknown"`: `.define cfg` / `kind: 1` / `.end` / `.log .type(cfg)` → `unknown`, and a struct too. Found with 4.7.

## 2. Code review, items left

### 2.1 CPU back-ends

- **6809:**
    - `LBRA` / `LBSR` emitted with a `$10` page-2 prefix (`10 16 …`, should be `16 …`), and their size differs between the passes;
    - negative indexed offsets, `#-1` and backward `,PCR` throw (unsigned `pushNumber`);
    - `0,X` emits the 8-bit form instead of `84`;
    - no `<` / `>` direct/extended override, no `SETDP`;
    - many instructions missing (`CMPX CLR INC DEC TST TFR EXG ANDCC ORCC LDS …`, indirect `[,X]`);
    - `PSHS` / `PULS` may map both `U` and `S` to `$40` (unverified).
- **Unknown mnemonics silently become labels**, emitting nothing (architecture #8): 6809 `SWI RTI MUL SYNC DAA SEX`, RV32I `ECALL EBREAK FENCE`. Decision needed: require `:` for labels, or warn when a "label" alone on its line looks like a mnemonic.
- **RV32I:**
    - `SRAI` encoded as `SRLI` (funct7 ignored);
    - no range or alignment checks on the B/J/I/S/U immediates (an out-of-range branch becomes branch-to-self);
    - no pseudo-ops (`li la mv j ret call nop`), no `%hi` / `%lo`;
    - `JALR ra,0(t0)` rejected.
- **ARM** is a two-instruction stub (`MOV #imm`, `B`). `#256` gives `#0`. Don't advertise it, or complete it.

### 2.2 Linker

- `link()` isn't idempotent: it appends to the output, `linkerSections` and each segment's `emitted`, so linking twice on one assembly doubles the output. Only re-assembling resets it. How the linker works: `src/linker/linker_internals.md`.
- `.SECTION NAME AT off` checks `NAME` against the _segments'_ names (`Segment already defined : NAME`), not the sections': a section named like a segment is an error, while two sections with one name are fine. And `.SECTION NAME` without `AT` ignores its name. To decide: what a section's name is for.
- A `FIXED` output's size is only checked at the very end of `link()`, so `.PC` and `.image_end` can pass it while the script runs, and the error (`Output file is too large…`) isn't located at the write that went past. Only `maxSize` is checked at each write.
- The final apply of `linkerSections` is `output.splice(start, n, ...section.data)`: a spread, so a very large section could hit V8's argument limit, as the writes did (1.76).
- Without a script, `rawBinaryLink` fills the gaps between segments with `0`, not with a `pad`, while a fixed segment's own unwritten bytes get its `pad`. To decide: is that wanted (REFERENCE.md doesn't say).
- The assembler's `.module` (`module.directive.ts`; it groups segments for the linker's `.WRITE MODULE`) always fails when the project file defines segments → `Segments were used before any module was defined.` The first project segment is selected before the source starts (`polyasm.ts:191`), which puts it in the implicit `__MAIN__` module. Modules only work with segments defined in the source.
- One skipped linker test: the hybrid `SEGMENTS` variable (the maintainer didn't remember what it held).
- The linker script's `FILENAME` is the script file being read, but falls back to the output file's name (`finalSegment.name`, empty before an `.OUTPUT`) when the linker has no file handler (library use): `resolveSysValue` in `linker.class.ts`. It isn't documented in `linker_script.md` nor tested. To decide: drop the fallback, so it is always the script's name, or keep it, and document and test it.

### 2.4 Build

- **Package unpublishable:**
    - `main` / `bin` point to `tsasm.js`, which isn't in `dist/`;
    - `publishIt` has no `dist/package.json`;
    - the bin is named `asm6502`;
    - no `files` / `exports` / `types` / `engines`;
    - `.d.ts` files are emitted for the tests.

### 2.5 Architecture

- **#1, two hand-copied passes:** `passOne` / `passTwo` and most directives' `handlePassOne` / `handlePassTwo` re-implement parsing separately. Suggested: one pass loop parametrised by the pass, each directive and instruction exposing `size()` and `emit()` from the same evaluation, and iterating until stable (max N passes) instead of reporting a phase error when a forward reference changes a size. Big: plan it first.
- **#6, god objects:** `Assembler` exposes parser, linker and symbol table as public mutable fields and is passed whole to some directives, while others get `DirectiveRuntime`. `Linker` is a segment store, a DSL interpreter and an output image.
- **#11, test gaps:**
    - an "assemble twice, compare pass sizes" harness would catch the whole phase-error class;
    - CLI exit codes;
    - multi-pass stability.
- 7 tests are skipped: review them (`.UNDEF()`, `.PROC` scoping, hybrid segments…).

## 3. Syntax: design questions

Found on 2026-10-26 by reviewing README and REFERENCE against the code. Each needs a decision before a fix.

### 3.4 `.namespace` isn't a block

`.end` alone → `there's no block to end`, `.namespace n {` → `Unexpected token after the .NAMESPACE name.`, and `.namespace a` then `.namespace b` just switches. Either a real block (`.end`, braces, nesting) or a switch, documented as one (`.end namespace` going back to `global`).

### 3.5 Case of `.define` properties

Symbols ignore case, properties don't: with `{ Id: 5 }`, `d[0].Id` works but `d[0].id` and `d[0].ID` → `Property … does not exist on object.` Ignore case, or document it.

### 3.6 Fractions without literals

`/` gives fractions, but `1.5` → `Invalid syntax: '.' must be followed by an identifier.` Options: an integer `/`, as ca65; or keep fractions in expressions and reject them where they land (1.37). Recommended: the second.

## 4. Features (ideas)

### 4.4 Bitwise NOT `~`

`!5` is `0`, and `~` is an unexpected character: `mask ^ $FF` is the only way. `~` is also one of the chars `.option local.prefix` and `anon.marker` accept: as an operator, it would keep its meaning elsewhere, as `!` does.

### 4.5 A run address different from the load address

As ca65's `.org` in a relocatable segment, ACME's `!pseudopc` or 64tass's `.logical`: code assembled for one address, written at another (a zero page routine, a relocated loader). Today `.org` in a segment pads: `nop` / `.org $2000` in a segment at `$1000` writes 4K of zeros.

### 4.7 Smaller ones

- `.continue`, to go to a loop's next iteration (`.break` ends the loop), as 64tass's;
- a `\0` escape;
- `.abs`, `.sin`, `.cos`, `.chr`, `.ord`: system functions to write user functions with (4.8).

### 4.14 Project file settings on the command line

After 4.13: change any project file setting for one run, e.g. turn a pass's listing on (`output.listing.pass2`, `output.listing.pass1`), or pick another `input.cpu`. To decide: the syntax (`--output.listing.pass2 true`, with the setting's path?), how a value gets its type (from the schema in `conf.ts`), how these names stay apart from the `.option` ones and their short names, and short forms for the usual ones (listing on).

### 4.18 65C816: direct page, absolute and long addressing

Long addressing is done in #212: the size from the value, `.b` / `.w` / `.l`, `jmp` / `jsr` in the program bank, forward references and relocatable values. What's left, the hints:

- **Hints, never encoding** (4.15 directives): `.dp <expr>` and `.dbank <expr>` say what D and DBR hold. They only let the assembler point out a shorter form: "`$2012` is in the direct page declared at …: `lda.b $12` is one byte shorter"; "`$7E2000` is in the data bank declared at …: `lda.w $7E2000` is one byte shorter". Without them, no hint. Their operand is a number: a relocatable value is an error, as where a number is (#180).
- **`.b` keeps the address's low byte** (#212), the offset in the direct page only when D is page-aligned: with another D, the hint gives the offset, `lda.b $11` for `$2012` with D at `$2001`.
- **Hints are reported** at a level of their own, not as warnings. On by default: there are none without `.dp` / `.dbank`, so writing one is already asking for them. `.option hints off` turns them off.

### 4.21 Segment attributes and symbols in the linker script

Steps 4 and 5 of the plan in 4.19: `seg.attrs` and `seg.relocs` are done in #182, `.symbol()` in #183.

- **Segment map:** the `output.segments` file doesn't write a segment's attributes.
- **`.export`:** if object files ever need it, a way for the source to choose which symbols a script sees. Today it sees them all.

### 4.22 Apple IIgs: OMF output (S16)

The script library `lib/omf.linker.asm` is done in #185: version 2.0 segments, LCONST, RELOC, INTERSEG, END.

- **Shipping the library:** today the user copies it next to their script. Once the package is publishable (2.4), it could ship with tsasm: embedded and included by a reserved name, or found on a search path.
- **Fixed segments:** an error in an OMF file. An absolute segment (its `start` as ORG) can come if needed.
- **Later:** the compact cRELOC (`$F5`) / cINTERSEG (`$F6`) and SUPER (`$F7`) records; DS (`$F1`) for a segment's trailing zeros; ExpressLoad.
- **File type:** S16 is ProDOS type `$B3`, a directory entry's field, not in the file: a disk image written by the script (as conan's), or an external tool (Cadius, AppleCommander).
- **To check:** the library's output against a known-good file (Merlin 16+ or ORCA/M output) and in an emulator: #185 checks it against the specification only.

### 4.23 Addresses over 16 bits: the PC's range

Before 4.18: the 65816 addresses 16 MB. The PC's range is done in #200: `CPUHandler.addressBits`, and leaving it is an error; a segment's range in #201, checked when it's selected; an instruction crossing a bank in #202, `CPUHandler.bankBits`; a segment's `banksize` in #203; the listing's addresses in #204; numbers over $FFFF in hex in #205; the output's size, `input.linker.maxSize`, in #206; `hexDump`'s addresses in #207. What's left:

- **A segment growing by megabytes:** see 4.37.

### 4.25 65816: the widths per `.proc`

After 4.16: the assembler reads the code in order, so a routine called with other widths than the code before it says so with `.a16`, `.i8`. To decide: whether a `.proc` saves the widths (and the mode) at its start and puts them back at its end, or declares them (`.proc f { a: 16 }`), or neither.

### 4.26 VS Code extension

The extension is done in #213, in `editors/vscode`: syntax colouring of `.asm` files, its grammar built from the CPUs' mnemonics (`CPUHandler.mnemonics`), and links on the paths of `.include`, `.incbin` and `.define … from`. Its errors in the Problems panel are done in #215 (4.27); what else the editor can know of a source is in 4.28–4.36. The linker scripts' own language, `.linker.asm`, is done in #247. What's left here:

- **Publishing** on the Marketplace, which needs a publisher account: today it's installed from a `.vsix`.
- **Files moved:** the extension rewrites the paths in the sources when a file moves (#279). Not done: the project file's paths (4.43), a path in a macro body (relative to the file calling the macro, which only an assembly knows), and a move outside VS Code (`git mv`, the Finder), which the extension isn't told of: its quick fix for a path whose file isn't there (#280) fixes it after the fact.
- **A linker script's errors:** the extension assembles a project without linking it, so a script's errors (`Segment 'NOPE' not found.`) are only the CLI's, not in the Problems panel. To decide: link after each assembly, without writing the output.

### 4.28 VS Code: go to a definition, and hover

Done in #216 for labels, constants, variables, local and anonymous labels, functions and their parameters, macros, through the library's `onSymbolReference`. What's left:

- **Namespaces and segments:** `gfx::` and `.segment CODE` aren't linked: neither keeps where it's defined (a namespace can be opened in several places, a segment comes from `.segment` or the project file).
- **Names the evaluator doesn't resolve as values:** the name in `.def(x)` / `.undef(x)`, a name a built-in function takes as an argument.
- **A file in no project** gets a text scan only.

### 4.37 Segments that keep statements, not bytes

The assembler writes every byte of a segment in memory, in a JavaScript array, before linking: a segment growing by megabytes fails. On a 32-bit CPU, `addi x0, x0, 0` / `.org $12345678` / `addi x0, x0, 0` in a resizable segment pads it up to `$12345678` → `Invalid array length`, a JavaScript error, with no segment or size. `.fill` stops at 1 MB since #239 (1.67), `.align`'s padding since #240 (1.78). An idea, from the object files: a segment keeps what to write (`.fill $100000, 0`, `.org`'s gap, an `.incbin`'s file), as an object file does, and the linker writes the bytes, as it writes the output. Until then, a check on how far `.org` moves a resizable segment could replace the JavaScript error: to decide with this.

### 4.41 A project symbol's line

A constant of `input.symbols` (4.40) is located at the project file without a line: `;conan.yaml` in the `.sym` file, `conan.yaml: note: defined here` for a redefinition, and the VS Code extension's go to definition opens the project file at its first line. js-yaml 5 doesn't give a key's position: the CLI would find the key's line in the text, as the extension's `keyLine` does for the schema's errors (`src/vscode/analysis.ts`), for a block mapping and a flow one (`symbols: { DISK_KB: 800 }`). The `.sym` line then gets its `:line:column` back, which the debugger reads.

### 4.42 A struct's instance in the symbol file

The `.sym` file writes an instance of a struct (4.7) as any symbol: `portal = * as PortalState` in conan's level 3 is `PORTAL: var number = $7900`, without its struct, and nothing names `$7901`-`$7903`. The debugger, which reads the `.sym` file, then has no name for those bytes, where separate labels (`portalOff`) gave one per byte: converting a block of variables to a struct loses them. The struct itself is there, an object of its offsets (`PORTALSTATE: const object = {"on":0,"off":1,…}`).

- **To decide, how the line says it:** the instance's struct in place of its type (`PORTAL: var PORTALSTATE = $7900`), after its value, or a line per field, as a `.proc`'s symbols follow its name (`PORTAL.OFF: var number = $7901`), which the debugger reads with no change, but one line per field and instance.

### 4.43 VS Code: the project file's paths on a move

Since #279 a moved file takes the paths of the sources to it along, but not the project file's: moving `main.asm` breaks `input.source`, and the project stops assembling. Same for `output.linker.script`, and for the outputs' paths when a folder moves (`output.object.path`, `output.listing.path`, …). The project file is relative to itself, and moving it changes all of them. Editing the YAML keeps its comments and layout only by editing the text: `js-yaml` doesn't give a key's position, so find the value's line as the extension's `keyLine` does for the schema's errors (`src/vscode/analysis.ts`), for a block mapping and a flow one. Same style rule as #279: a path keeps its `./` and its quotes.

### 4.48 VS Code: a code lens on a definition

Above a macro, a function or a label: `N references`, and for a label its address, from the index the extension has (Shift+F12's references, the address hints). To decide: whether it's too much on a line of its own, or set by a `tsasm.codeLens` setting.

### 4.49 VS Code: rename a namespace or a segment

F2 renames a symbol, a macro, a function (done), not a namespace or a segment: neither keeps where it's defined (4.28), and a namespace can be opened in several places. Comes after 4.28's "Namespaces and segments".

### 4.50 VS Code: a call hierarchy for macros

VS Code's call hierarchy (F1, "Show Call Hierarchy") on a macro: who calls it, and what it calls. The include tree (4.47) covers files, not macros. From the calls the assembly's `includeStack` already keeps (the macro entries), as the references have them.

### 4.53 The listing shows a segment's size as 0

`.sizeof(CODE)` (TODO 4.52, in the CHANGELOG) is patched in once pass 2 is over, after the listing lines were written: they show its bytes as 0. The `onEmit` option reports them so too. Patch them where they are reported, or list the line again.

### 4.54 Text defaults for macro parameters

A default can't be text (`.macro m x = {#5}`): the `{` opens the macro's body, and ends the line the parameters are read from, so it is never read as part of a default. Done 4.1 without it; an addressing mode as a default is an error when a call uses it.

### 4.55 Checked macro parameters

Proposal: optional `name: type` annotations in either declaration form, for example `.macro readWord destination: addr16` or `.macro readWord(destination: addr16)`. The call is still `readWord KEY`. Start with unsigned integer widths such as `u8` and `u16`, and consider `addr16` for a 16-bit address. An `addr16` accepts an absolute integer in `$0000..$FFFF`. Decide how to accept a whole relocatable address and enforce the range when its placement is known.

- **Binding:** evaluate an annotated argument once at the call's address and in the argument's scope. Check it even when the body never uses it or only uses it in an untaken branch. The first checked binding fixes the value of `*` at that call. Unannotated arguments keep their existing evaluation at each use, including raw operands such as `{table,x}`.
- **Defaults and rest parameters:** bind left to right. In `.macro box w: u16, h: u16 = w, area: u16 = w*h`, an omitted argument is evaluated and checked before the body runs. A checked default can use earlier parameters and symbols available at the call, but cannot depend on a local defined in the body. If `w` is unannotated, the checked default evaluates its expression at the call, while direct uses of `w` in the body still evaluate where they appear. In `.macro words ...values: u16`, check each rest argument.
- **Forwarding:** pass a bound value through unchanged. A receiving checked parameter applies its own constraint, so a `u16` value of `$1234` forwarded to `u8` is an error. An unannotated parameter can forward an expression to the first checked parameter that evaluates it. Point a failed check at the original argument and identify the receiving macro and parameter.
- **Forward references:** defer binding and validation until the value is known, retaining the call site for evaluation and diagnostics. This also applies to dependent defaults and forwarded values. An undefined symbol is still an error when the parameter is unused. Layout-sensitive uses such as `.repeat count` still follow the assembler's existing pass rules.
- **VS Code:** show annotated parameters in hover and signature help alongside the existing `@param`, `@in` and `@out` documentation (4.56, #289).

## 5. Documentation (REFERENCE.md)

### 5.5 CPUs

Only the 65C02 is documented. The `.cpu` names and the 6809 and RV32I syntax aren't, and README's `input.cpu` lists `65C02` only.
