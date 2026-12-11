; ASOFT2: a new BASIC for the Apple //e, a ProDOS system file.
; Shows the layout only: the code is a sketch, the build is the point.
;
;   main memory:   $2000 LOADER (ProDOS runs it, then it's free)
;                  $B000 CLI    (the replacement of BASIC.SYSTEM)
;                  $BE00 TRAMP  (calls the ROM, and the auxiliary card)
;                  the language card of the main memory is ProDOS's: it's never written
;   auxiliary:     the language card: bank 1, bank 2 at $D000, and $E000 up

COUT    .equ $FDED              ; ROM: print the character in A
RDKEY   .equ $FD0C              ; ROM: wait for a key, in A

; What the loader's table says an image goes to: main memory, or a bank of the
; auxiliary card, by the low byte of the soft switch that turns it on.
K_MAIN  .equ 0
K_AUX1  .equ $8B                ; $C08B: bank 1, read and write RAM
K_AUX2  .equ $83                ; $C083: bank 2
K_END   .equ $FF

; The loader's zero page (the entry of the table), then the program's.
KIND    .equ $06
SRC     .equ $07
DST     .equ $09
LEN     .equ $0B
STR     .equ $FA

; Calls a ROM routine through the trampoline: A, X and Y reach it unchanged.
.macro rom target
    pha
    lda #<target
    sta ROMTARGET
    lda #>target
    sta ROMTARGET+1
    pla
    jsr romcall
.end

; Calls a routine of the auxiliary card, in bank 1 or 2.
.macro callaux bank, target
    lda #bank
    sta AUXSWITCH
    lda #<target
    sta CALLTARGET
    lda #>target
    sta CALLTARGET+1
    jsr auxcall
.end

.macro print str
    lda #<str
    sta STR
    lda #>str
    sta STR+1
    jsr printstr
.end

; ---------------------------------------------------------------------------
; LOADER, $2000: ProDOS loads the file there and jumps to it. The images
; aren't where they run: it copies each to its place, and starts the CLI.
; ---------------------------------------------------------------------------
.segment LOADER
loader:
    ldx #0
:entry
    lda table,x
    cmp #K_END
    beq :done
    ldy #0
:get                            ; the 7 bytes of the entry, to zero page
    lda table,x
    sta KIND,y
    inx
    iny
    cpy #7
    bne :get
    phx
    lda KIND
    beq :main
    jsr auxcopy
    bra :copied
:main
    jsr copy
:copied
    plx
    bra :entry
:done
    jmp cli

; SRC -> DST, LEN bytes, in main memory.
copy:
    ldx LEN+1
    beq :tail
    ldy #0
:page
    lda (SRC),y
    sta (DST),y
    iny
    bne :page
    inc SRC+1
    inc DST+1
    dex
    bne :page
:tail
    ldx LEN
    beq :end
    ldy #0
:byte
    lda (SRC),y
    sta (DST),y
    iny
    dex
    bne :byte
:end
    rts

; SRC (main memory) -> DST (the auxiliary card, in the bank KIND says), LEN bytes.
; With ALTZP on, the zero page and the stack are the auxiliary's, and so is the card: so
; nothing there is read from zero page, and nothing pushed. The loop's addresses
; are in its own operands, patched before.
auxcopy:
    jsr lcsave                  ; the main card's state, as ProDOS left it
    php
    lda SRC
    sta :rd+1
    sta :rd2+1
    lda SRC+1
    sta :rd+2
    lda DST
    sta :wr+1
    sta :wr2+1
    lda DST+1
    sta :wr+2
    lda KIND
    sta :sw+1
    sta :sw2+1
    lda LEN
    sta :cnt+1
    ldx LEN+1
    sei
    sta $C009                   ; ALTZP on
:sw
    bit $C08B                   ; read twice: RAM, and write enabled
:sw2
    bit $C08B
    ldy #0
    cpx #0
    beq :fin
:page
:rd
    lda $0000,y
:wr
    sta $0000,y
    iny
    bne :page
    inc :rd+2
    inc :wr+2
    dex
    bne :page
:fin                            ; the last bytes, from where the pages ended
    lda :rd+2
    sta :rd2+2
    lda :wr+2
    sta :wr2+2
:cnt
    ldx #0
    beq :end
:byte
:rd2
    lda $0000,y
:wr2
    sta $0000,y
    iny
    dex
    bne :byte
:end
    sta $C008                   ; ALTZP off
    plp
    jmp lcrestore

; One entry for each image: kind, where it is (the linker script fills it in), where it goes, its size.
; The trampoline is first: auxcopy uses it.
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
    .db K_AUX2
t_auxlc2:
    .dw 0, auxlc2_start, auxlc2_end - auxlc2_start
    .db K_AUX1                  ; $E000 and up are the same in both banks
t_auxhi:
    .dw 0, auxhi_start, auxhi_end - auxhi_start
    .db K_END

; ---------------------------------------------------------------------------
; CLI, $B000: the command line, just below the trampoline's page.
; ---------------------------------------------------------------------------
.segment CLI
cli_start:
cli:
    print banner
    callaux K_AUX1, aux1_hello
    callaux K_AUX2, aux2_hello
:   rom RDKEY                   ; a BASIC would read a line and run it here
    rom COUT
    bra :-

printstr:
    ldy #0
:   lda (STR),y
    beq :+
    ora #$80
    rom COUT
    iny
    bne :-
:   rts

banner: .cstring "ASOFT2 FOR THE APPLE //E\r"
cli_end:

; ---------------------------------------------------------------------------
; TRAMP, $BE00: the last page below ProDOS's. In main memory, so that the ROM and the
; auxiliary card can both be called from it, whichever is on.
; ---------------------------------------------------------------------------
.segment TRAMP
tramp_start:
ROMTARGET:  .dw 0
CALLTARGET: .dw 0
AUXSWITCH:  .db 0
lc_read:    .db 0
lc_bank:    .db 0

; The main card's state: is it read, and bank 2. These bits are the switches',
; one set for the main card and the auxiliary one.
lcsave:
    lda $C012
    sta lc_read
    lda $C011
    sta lc_bank
    rts

; Puts it back, write-protected: nothing here writes to ProDOS's card.
lcrestore:
    lda lc_read
    bmi :ram
    bit $C082                   ; the ROM
    rts
:ram
    lda lc_bank
    bmi :bank2
    bit $C088                   ; bank 1
    rts
:bank2
    bit $C080                   ; bank 2
    rts

; Calls the ROM routine at ROMTARGET. It can be called from the auxiliary side: the ROM
; works on the main zero page and stack, and the main card is off then.
romcall:
    sta :a
    lda $C016                   ; bit 7: ALTZP is on
    sta :altz
    sta $C008                   ; main zero page, stack and card
    jsr lcsave
    lda :a
    bit $C082                   ; ROM on
    jsr :go
    sta :a
    jsr lcrestore
    lda :altz
    bpl :main
    sta $C009                   ; back to the auxiliary side
:main
    lda :a
    rts
:go
    jmp (ROMTARGET)
:a:    .db 0
:altz: .db 0

; Calls CALLTARGET in the bank AUXSWITCH turns on, with the auxiliary zero page, stack and
; card, interrupts off, then puts the main card back as ProDOS had it. A, X and Y reach the
; routine, and come back; the flags don't.
auxcall:
    sta :a
    php
    sei
    jsr lcsave
    lda AUXSWITCH
    sta :sw+1
    sta :sw2+1
    lda :a
    sta $C009                   ; ALTZP on
:sw
    bit $C08B
:sw2
    bit $C08B
    jsr calljmp
    sta $C008                   ; ALTZP off
    sta :a
    jsr lcrestore
    lda :a
    plp
    rts
:a: .db 0

calljmp:
    jmp (CALLTARGET)
tramp_end:

; ---------------------------------------------------------------------------
; The auxiliary memory's language card: $D000 holds two banks, one at a time; $E000 up
; is common. Both banks are assembled at $D000: their labels are different.
; The code runs with the auxiliary zero page and stack, and main memory below $C000.
; ---------------------------------------------------------------------------
.segment AUXLC1
auxlc1_start:
aux1_hello:
    print aux1_text
    rts
aux1_text: .cstring "AUX LC BANK 1\r"
auxlc1_end:

.segment AUXLC2
auxlc2_start:
aux2_hello:
    print aux2_text
    rts
aux2_text: .cstring "AUX LC BANK 2\r"
auxlc2_end:

.segment AUXHI
auxhi_start:
aux_version: .db 1, 0
auxhi_end:
