# ASOFT2.SYSTEM: a ProDOS system file, loaded whole at $2000 and run from there.
# The file is the image of memory from $2000: the loader, then the images it copies
# to the top of main memory (the CLI, the trampoline) and to the auxiliary language card.
LOAD = .segment("LOADER").start

# The CLI is copied over $B000 and up: the file must end before, or the loader would copy over what it still has to copy.
.OUTPUT "asoft2.system" MAX $B000 - LOAD

# The CLI is below the trampoline's page. The trampoline's own page is guarded by its banksize.
.IF .segment("CLI").start + .segment("CLI").size > .segment("TRAMP").start
    .ERROR "CLI is ", .segment("CLI").size, " bytes: it runs into the trampoline's page"
.END

# Where an image is in memory once the file is loaded is its offset in the file + $2000:
# the loader's table gets it, from the symbol of its field.
.macro place seg, field
    .LOG seg, " at ", .hex(LOAD + .PC)
    .WRITE WORD LOAD + .PC AT .symbol(field) - LOAD
    .WRITE SEGMENT seg
.end

.WRITE SEGMENT "LOADER"
place "TRAMP", "t_tramp"        # first: the loader uses it to copy the others
place "CLI", "t_cli"
place "AUXLC1", "t_auxlc1"
place "AUXLC2", "t_auxlc2"
place "AUXHI", "t_auxhi"

.FOR s OF .UNWRITTEN_SEGMENTS
    .ERROR "segment ", s.name, " isn't in the file"
.END
