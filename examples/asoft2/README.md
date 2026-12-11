# Example: ASOFT2, a BASIC for the Apple //e in one ProDOS system file

A program that lives in several memories at once (the top of main memory, the auxiliary memory's language card, two banks of it) but ships as **one file**, `asoft2.system`, which ProDOS loads and runs. It shows what the [linker](../../src/linker/linker_script.md) is for: segments assembled at the addresses they run at, and a script that lays them out in the file.

The files:

| File                                     | What                                                     |
| ---------------------------------------- | -------------------------------------------------------- |
| [`asoft2.yaml`](asoft2.yaml)             | The project: the CPU, the six segments, the script       |
| [`asoft2.asm`](asoft2.asm)               | The source: loader, CLI, trampoline, auxiliary card code |
| [`asoft2.linker.asm`](asoft2.linker.asm) | The linker script: builds the system file                |

Build it from this folder, with the CLI built (`pnpm exec rollup -c rollup.config.js --environment TARGET:cli` at the root):

```shell
node ../../dist/tsasm asoft2.yaml
```

This writes `asoft2.system` (558 bytes), the listing `asoft2.asm.lst` and the symbols `asoft2.asm.sym`.

**What is tested, and what isn't.** It assembles and links, and the bytes of the loader's table were checked against the symbols (below). The program itself was not run, in an emulator or on a machine: what it does at run time is a sketch to give the segments something to hold. The soft switch and ALTZP handling in particular follows my reading of the Apple //e's behaviour, one set of language card switches (`$C011`, `$C012`) for both cards, with ALTZP choosing which card they act on. Check it against the Technical Reference before relying on it.

## The problem

A ProDOS system file (type `$FF`, a name ending in `.system`) has no header and no relocation: ProDOS reads it **whole at `$2000`** and jumps to `$2000`. The program wants to run elsewhere:

| Where                           | What                                     | Why there                                                |
| ------------------------------- | ---------------------------------------- | -------------------------------------------------------- |
| `$2000`                         | The loader                               | It is where ProDOS jumps. It is free once it has run     |
| `$B000` and up                  | The CLI, a replacement of `BASIC.SYSTEM` | Out of the way of the programs it loads, which start low |
| `$BE00`–`$BEFF`                 | The trampoline                           | The last page below ProDOS's global page, `$BF00`        |
| `$D000`, auxiliary card, bank 1 | Code and data                            |                                                          |
| `$D000`, auxiliary card, bank 2 | Code and data                            | The same addresses, the other bank                       |
| `$E000` and up, auxiliary card  | Code and data                            | Common to both banks                                     |

The main memory's language card, with ProDOS's MLI, is **never written**.

None of them can be where it runs in the file, which is at `$2000` and up: the file holds their bytes after the loader, and the loader copies them.

```
the file                                          memory, once the program runs
┌───────────────┐ $2000
│ LOADER        │  copies the images,             main  $2000  LOADER (done)
│  + its table  │  jumps to the CLI                     $B000  CLI        ← copied
├───────────────┤                                       $BE00  TRAMP      ← copied
│ TRAMP image   │ ──────────────────────────────►  aux  LC 1  $D000  AUXLC1   ← copied
│ CLI image     │ ──────────────────────────────►       LC 2  $D000  AUXLC2   ← copied
│ AUXLC1 image  │ ──────────────────────────────►       LC    $E000  AUXHI    ← copied
│ AUXLC2 image  │ ──────────────────────────────►
│ AUXHI image   │ ──────────────────────────────►
└───────────────┘
```

## The segments

Each is assembled **at its run address**: `jsr romcall` in the CLI is a `jsr $BE…`, and a call to `aux1_hello` goes to `$D000`. The assembler doesn't know the file's layout, and doesn't need to.

```yaml
input:
    cpu: 65C02
    source: asoft2.asm
    segments:
        - { name: LOADER, start: 0x2000, size: 0, resizable: true }
        - { name: CLI, start: 0xB000, size: 0, resizable: true }
        - { name: TRAMP, start: 0xBE00, size: 0, resizable: true, banksize: 0x100 }
        - { name: AUXLC1, start: 0xD000, size: 0, resizable: true, banksize: 0x1000 }
        - { name: AUXLC2, start: 0xD000, size: 0, resizable: true, banksize: 0x1000 }
        - { name: AUXHI, start: 0xE000, size: 0, resizable: true, banksize: 0x2000 }
```

- **All grow** (`size: 0`, `resizable`): the file holds exactly their bytes. The loader is the first in the file and the others aren't in place, so nothing needs to be padded.
- **`banksize` is a guard.** `TRAMP` with `banksize: 0x100` can't leave its page (`Segment 'TRAMP' … crosses a bank`): it is the last page, `$BE00`, and `$BF00` is ProDOS's. `AUXLC1` and `AUXLC2` can't grow past `$DFFF`, `AUXHI` past `$FFFF`.
- **`CLI` has no bank:** `$B000`–`$BDFF` isn't a power of two. The script checks it instead.
- **`AUXLC1` and `AUXLC2` are both at `$D000`.** Two segments at one address would overlap in a direct link, the later one winning, but here the script writes them one after the other. Their labels are different (`aux1_hello`, `aux2_hello`): the assembler doesn't see two banks, just two segments.

In the source, `.segment NAME` selects one, and each starts and ends with a label (`tramp_start` … `tramp_end`, …). Two labels of one segment, subtracted, are its size: the loader's table reads them.

## The loader and its table

The loader is table-driven. One entry per image, 7 bytes: the **kind**, **where the image is** in memory once the file is loaded, **where it goes**, and its **length**:

```as
table:
    .db K_MAIN
t_tramp:
    .dw 0, tramp_start, tramp_end - tramp_start
    .db K_MAIN
t_cli:
    .dw 0, cli_start, cli_end - cli_start
    .db K_AUX1
t_auxlc1:
    .dw 0, auxlc1_start, auxlc1_end - auxlc1_start
    ...
    .db K_END
```

Everything is known to the assembler but one value: **where the image is**, the first `.dw`. It is where the script puts the image in the file, plus `$2000`, so only the script knows it. The source leaves `0` there, and gives the field a label (`t_tramp`) so the script can find it.

The kind is `K_MAIN` (0), or **the low byte of the soft switch** that turns on the auxiliary bank: `K_AUX1` is `$8B` (`$C08B`), `K_AUX2` is `$83`. A table entry is then enough to know how to copy it.

- **Main memory** (`copy`): `(SRC),y` to `(DST),y`, pages then the tail.
- **Auxiliary card** (`auxcopy`): `AUXMOVE` can't be used, as it copies to the auxiliary _main_ memory, not the card. The card is reached by switching ALTZP on (`sta $C009`), which swaps the zero page, the stack and the card for the auxiliary ones, then the bank on with two reads of its switch. From there the routine **uses no zero page and no stack**: they aren't the loader's. The source, the destination and the count are patched in the loop's operands before (`sta :rd+1`…), and the switch's low byte in the two `bit` instructions.
- **The main card is kept.** The switches are shared, so turning a bank of the auxiliary card on turns the main one's the same way, and bank 2 would hide ProDOS's MLI. `auxcopy` saves the state (`lcsave`) and puts it back (`lcrestore`), write-protected.

The **trampoline is first in the table**: `auxcopy` calls `lcsave`, which is in it.

At the end of the table the loader jumps to `cli`.

## The trampoline

The ROM and the language cards share addresses, and the auxiliary side has its own zero page and stack. So a call from one side to another goes through code that is in none of them: main memory, below `$C000`. The trampoline is that code, in the last page below ProDOS's.

**Calling the ROM**, from anywhere:

```as
.macro rom target
    pha
    lda #<target
    sta ROMTARGET
    lda #>target
    sta ROMTARGET+1
    pla
    jsr romcall
.end

    rom COUT
```

`romcall` goes to the main side (`sta $C008`: ALTZP off, if it was on), because the ROM works with the main zero page and stack. It saves the card's state, turns the ROM on (`bit $C082`), calls it through `jmp (ROMTARGET)`, puts the state back, and returns to the side it was called from. A, X and Y reach the routine unchanged: the macro saves A with `pha` and touches neither X nor Y. So `print`, in the CLI, works from an auxiliary routine too.

**Calling the auxiliary card**, from the CLI:

```as
    callaux K_AUX1, aux1_hello
```

`auxcall` saves the main card's state, switches ALTZP on, turns the bank on, calls `CALLTARGET`, then switches back and restores the main card. Interrupts are off meanwhile (`sei`, `php`/`plp` around). A, X and Y reach the routine and come back; the flags don't.

## The linker script

[`asoft2.linker.asm`](asoft2.linker.asm), whole:

```as
LOAD = $2000

.OUTPUT "asoft2.system" MAX $B000 - LOAD

.IF .segment("CLI").start + .segment("CLI").size > .segment("TRAMP").start
    .ERROR "CLI is ", .segment("CLI").size, " bytes: it runs into the trampoline's page"
.END

.macro place seg, field
    .LOG seg, " at ", .hex(LOAD + .PC)
    .WRITE WORD LOAD + .PC AT .symbol(field) - LOAD
    .WRITE SEGMENT seg
.end

.WRITE SEGMENT "LOADER"
place "TRAMP", "t_tramp"
place "CLI", "t_cli"
place "AUXLC1", "t_auxlc1"
place "AUXLC2", "t_auxlc2"
place "AUXHI", "t_auxhi"

.FOR s OF .UNWRITTEN_SEGMENTS
    .ERROR "segment ", s.name, " isn't in the file"
.END
```

Line by line:

- **`.OUTPUT "asoft2.system" MAX $B000 - LOAD`**: the file is at most `$9000` bytes, so that loaded at `$2000` it ends before `$B000`, where the CLI is copied. A longer file would have the loader copy over images it hasn't copied yet. Writing more is an error. With the segments' limits above, the images add up to at most about `$5100` bytes, so it can't fire here: it is the statement of the constraint, for the day a segment's limit moves. It also names the output file, over the project's `output.object.path`.
- **`.IF .segment("CLI")…`**: the CLI grows without a limit, and the trampoline starts at `.segment("TRAMP").start`: a check the assembler can't do, as the two segments don't know each other. `.segment("CLI")` is the segment as the assembler left it: `.start`, `.size`.
- **`.WRITE SEGMENT "LOADER"`**: first, so the file starts with what ProDOS jumps to.
- **`place`**: for each image. `.PC` is the offset in the file where the next item goes, so `LOAD + .PC` is the address the image will have in memory. `.symbol(field)` is the address of the table's field in the assembled source (`t_tramp`, a label of `LOADER`), so `.symbol(field) - LOAD` is its offset in the file. `.WRITE WORD … AT offset` writes that address there, in the loader's table, **over what is already written**, and without moving `.PC`; then `.WRITE SEGMENT` appends the image.
- **`.FOR s OF .UNWRITTEN_SEGMENTS`**: a segment added to the project and forgotten in the script is an error, not a file that silently lacks it.

The order of the script decides `.PC`, hence the table: the two can't disagree.

## What comes out

With `linker: true` in the project's `listing`, the listing ends with the script's `.LOG`s:

```
--- Linker Begin ---

TRAMP	 at 	$20E1
CLI	 at 	$216C
AUXLC1	 at 	$21F2
AUXLC2	 at 	$220F
AUXHI	 at 	$222C

OUTPUT FILE: asoft2.system

--- Linker End ---
```

The loader is `$E1` bytes (`$2000` to `$20E0`), and the images follow, back to back. The loader's table in the file, from its offset `$BD` (`$20BD` in memory), is:

```
00 E1 20 00 BE 8B 00     main    image at $20E1, to $BE00, $8B bytes   TRAMP
00 6C 21 00 B0 86 00     main    image at $216C, to $B000, $86 bytes   CLI
8B F2 21 00 D0 1D 00     aux 1   image at $21F2, to $D000, $1D bytes   AUXLC1
83 0F 22 00 D0 1D 00     aux 2   image at $220F, to $D000, $1D bytes   AUXLC2
8B 2C 22 00 E0 02 00     aux 1   image at $222C, to $E000, 2 bytes     AUXHI
FF
```

The destination and the length come from the assembler, the image's place from the script. Change the code, and they follow: nothing in the source or the script holds an address twice.

## Putting it on a disk

`asoft2.system` is only the file's content. A ProDOS disk image needs its **type `$FF`** (SYS) and its **auxiliary type `$2000`** (the load address), which are in the disk's directory entry, not in the file. A tool that adds files to ProDOS images sets them (Cadius takes them from the name, `asoft2.system#FF2000`; CiderPress II has them in its Add dialog). Put it on a boot disk next to `PRODOS`, as the first `.system` file there: ProDOS runs it at the end of its start-up.

## Things this example doesn't settle

- **The CLI has no ProDOS calls yet.** It owns `$B000`–`$BEFF`, where `BASIC.SYSTEM` was, and the MLI is intact, so a `jsr $BF00` works from the main side. From the auxiliary side it needs the trampoline too, as the ROM does: a `mli` macro like `rom`, with the main card on instead of the ROM. Not written.
- **Interrupts.** `auxcall` and `auxcopy` run with them off. In the card's banks, `$FFFA`–`$FFFF` are the vectors in RAM, which this example doesn't set: an interrupt taken with the auxiliary card on would jump to garbage. Setting the vectors takes a segment of their own at `$FFFA`: a `.org $FFFA` in `AUXHI` would pad it from `$E000`, and the file with it, by `$1FFA` bytes.
- **The card's write state** isn't readable (`$C011` and `$C012` tell the bank and whether it's read), so `lcrestore` write-protects. If ProDOS's card was write-enabled, it isn't after; nothing here writes there.
