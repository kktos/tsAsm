import { EventEmitter } from "node:events";
import { ExpressionEvaluator } from "../assembler/expression";
import type { ValueHolder } from "../assembler/expression.types";
import { DEFAULT_OPTIONS } from "../assembler/options";
import { Parser } from "../assembler/parser.class";
import type { FileHandler, StreamState } from "../assembler/polyasm.types";
import type { RelocValue } from "../assembler/reloc-value.class";
import { PASymbolTable, type SymbolValue } from "../assembler/symbol.class";
import type { Endianness } from "../cpu/cpuhandler.interface";
import type { DirectiveContext, DirectiveRuntime } from "../directives/directive.interface";
import { MacroHandler } from "../directives/macro/handler";
import { ErrorLocator } from "../helpers/error-locator.class";
import { NullLister } from "../helpers/lister.class";
import type { Logger } from "../helpers/logger.class";
import { StreamManager } from "../helpers/stream-manager.class";
import type { ScalarToken, Token } from "../shared/lexer/lexer.class";
import { pushNumber } from "../utils/array.utils";
import { AsmError, type DefinitionSite } from "../utils/error.utils";
import { getHex } from "../utils/hex.util";
import { stringToBytes } from "../utils/string.utils";
import { Dispatcher } from "./directives/dispatcher.class";

/** A relocatable value written in a segment: when it's loaded, the address of the value's segment is added there. */
export interface Fixup {
	/** Where its bytes start, from the start of the segment holding them. */
	offset: number;
	/** How many bytes: 1 to 4. */
	size: number;
	/** How many bits the address is shifted right before its `size` bytes are written: 0, 8 for `>`, 16 for `^`. */
	shift: number;
	/** The segment the value is in. */
	segment: string;
	/** The value's offset in that segment. */
	targetOffset: number;
}

/** A segment's size written in a segment (`.dw .sizeof(CODE)`): patched in, once every source is assembled. */
export interface SizeFixup {
	/** Where its bytes start, from the start of the segment holding them. */
	offset: number;
	/** How many bytes: 1 to 4. */
	size: number;
	/** Set when `<` (0), `>` (8) or `^` (16) took one byte of it: that byte is all it writes. Else the whole size fills `size` bytes. */
	shift?: number;
	/** The segment whose size it is. */
	segment: string;
	/** What is added to that size: `.sizeof(CODE) - 1`. */
	delta: number;
	/** Whether its bytes are written most significant first. */
	bigEndian: boolean;
	/** The statement writing it, for the error when the value doesn't fit. */
	at?: Token;
}

/** A segment's attributes: the keys of its definition the assembler doesn't know, in lowercase, for the linker script. */
export type SegmentAttributes = Record<string, number | string>;

/** An output file the script writes: its image, and what the script writes at an offset of it (a `.SECTION … AT`, a `.WRITE … AT`), applied in order over the complete image. */
interface Output {
	image: Segment;
	sections: Segment[];
}

const newOutput = (): Output => ({ image: { name: "", start: 0, size: Number.POSITIVE_INFINITY, data: [], resizable: true }, sections: [] });

export interface Segment {
	name: string;
	start: number;
	size: number;
	data: number[];
	/** Whether this segment may grow when writes go past its declared size. Default: false (fixed). */
	resizable?: boolean;
	/** Value used to pad the segment to its declared size when linking. Default: 0. */
	pad?: number;
	/** Whether this segment has no address until it's loaded: its `start` is 0. Default: false. */
	relocatable?: boolean;
	/** Whether this segment has been emitted to the final image. */
	emitted?: boolean;
	/** The relocatable values written in it, recorded in pass 2. */
	relocs?: Fixup[];
	/** The sizes of segments written in it, recorded in pass 2 and patched in by `resolveSizes()`. */
	sizeFixups?: SizeFixup[];
	/** Its attributes, which only the linker script reads (`seg.attrs.kind`). */
	attrs?: SegmentAttributes;
	/** The size of its bank, only when the definition gives one: a fixed segment stays in one bank, a relocatable one is no bigger. 0 is no bank. */
	banksize?: number;
}

/** What a segment is defined with: any field left out is 0, false or no attributes. */
export type SegmentParams = Partial<Pick<Segment, "start" | "size" | "pad" | "resizable" | "relocatable" | "attrs" | "banksize">>;

/** A number in a message: `$10000`; a negative one in decimal. */
const hex = (value: number) => (value < 0 ? String(value) : `$${value.toString(16).toUpperCase()}`);

/** The largest output the linker makes, by default: 1 MB. */
export const DEFAULT_MAX_SIZE = 0x100000;
/** The most `maxSize` can be: 16 MB, the 65816's whole space. Past it, the output's bytes could take Node's memory. */
export const MAX_SIZE_LIMIT = 0x1000000;
export const MAX_SIZE_TEXT = "1 to $1000000 (16 MB)";
export const isMaxSize = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_SIZE_LIMIT;

export class Linker {
	public segments: Segment[] = [];

	private modules: Map<string, Segment[]> = new Map();
	private emittedModules: Set<string> = new Set();
	public streamManager?: StreamManager;
	public currentModule: Segment[] = [];

	/** The output files the script writes, in the order it names them: at least one, unnamed until an `.OUTPUT`. */
	private outputs: Output[] = [newOutput()];
	/** The output the script is writing to. */
	private currentOutput: Output = this.outputs[0] as Output;
	/** The segment being written to: none until useSegment() (or link(), which selects the output image). */
	public currentSegment: Segment | undefined;
	/** Where each segment's code continues when it's selected again. */
	private resumePC = new Map<Segment, number>();

	private isLittleEndian = true;
	private _maxSize = DEFAULT_MAX_SIZE;

	public PC: ValueHolder;

	constructor(
		private readonly startPC: number,
		private fileHandler?: FileHandler,
		/** The assembled source's symbols, global or `ns::name`, that the script reads with `.symbol()`. */
		private readonly findSourceSymbol?: (name: string) => SymbolValue | undefined,
	) {
		this.PC = { value: startPC };
		this.modules.set("__MAIN__", this.currentModule);
	}

	/** Back to the state after construction: no segments, sections or modules, an empty output. Keeps the same PC object. */
	public reset() {
		this.segments = [];
		this.currentModule = [];
		this.modules = new Map([["__MAIN__", this.currentModule]]);
		this.emittedModules = new Set();
		this.outputs = [newOutput()];
		this.currentOutput = this.outputs[0] as Output;
		this.currentSegment = undefined;
		this.resumePC.clear();
		this.isLittleEndian = true;
		this.PC.value = this.startPC;
	}

	/** The largest output, with or without a linker script: past it, linking is an error. */
	public get maxSize(): number {
		return this._maxSize;
	}

	public set maxSize(size: number) {
		if (!isMaxSize(size)) throw new Error(`The linker's maxSize, ${hex(size)}, isn't ${MAX_SIZE_TEXT}.`);
		this._maxSize = size;
	}

	public findSegment(name: string): Segment | undefined {
		return this.segments.find((s) => s.name === name);
	}

	/** A segment: from `start`, `size` bytes of `pad`, growing on writes when `resizable`. */
	public addSegment(name: string, { start = 0, size = 0, pad = 0, resizable = false, relocatable = false, attrs = {}, banksize }: SegmentParams = {}) {
		const seg = this.findSegment(name);
		if (seg) throw new Error(`Segment already defined : ${name}`);
		if (banksize !== undefined && banksize !== 0 && !(banksize >= 1 && Number.isInteger(Math.log2(banksize))))
			throw new Error(`Segment '${name}': its banksize, ${hex(banksize)}, isn't 0 (no bank) or a power of two.`);

		// If size is zero, create an empty data array. If resizable is true, the segment will grow on writes.
		const newSeg: Segment = {
			name,
			start,
			size,
			data: size > 0 ? Array.from({ length: size }, () => pad) : [],
			resizable,
			pad,
			relocatable,
			emitted: false,
			relocs: [],
			attrs,
			// Only when given: a linker script tells a banksize of 0, anywhere, from none with `.has(seg, "banksize")`.
			...(banksize !== undefined && { banksize }),
		};
		this.checkBank(newSeg, size);
		this.segments.push(newSeg);
	}

	/** A segment of `size` bytes in its bank: a fixed one doesn't cross one, a relocatable one is no bigger. */
	private checkBank(segment: Segment, size: number) {
		const { banksize } = segment;
		if (!banksize || size === 0) return;
		if (segment.relocatable) {
			if (size > banksize) throw new Error(`Segment '${segment.name}' is ${hex(size)} bytes, more than its banksize, ${hex(banksize)}.`);
			return;
		}
		const end = segment.start + size - 1;
		if (Math.floor(segment.start / banksize) !== Math.floor(end / banksize))
			throw new Error(`Segment '${segment.name}' (${hex(segment.start)}..${hex(end)}) crosses a bank: its banksize is ${hex(banksize)}.`);
	}

	/** What follows is written at `offset` of the output: `.PC` is the offset where the next byte goes. */
	public addLinkerSection(name: string, offset: number) {
		const seg = this.findSegment(name);
		if (seg) throw new Error(`Segment already defined : ${name}`);
		this.checkOffset(offset, 0);

		const newSeg: Segment = { name, start: offset, size: 0, data: [] };
		this.currentOutput.sections.push(newSeg);
		this.currentSegment = newSeg;
		this.PC.value = offset;
	}

	public addInlineSection(_name: string) {
		this.currentSegment = this.currentOutput.image;
		this.PC.value = this.currentOutput.image.data.length;
	}

	public addModule(name: string) {
		let module = this.modules.get("__MAIN__");
		if (module) {
			if (this.currentModule.length) throw new Error("Segments were used before any module was defined.");
			this.modules.delete("__MAIN__");
		}

		module = this.modules.get(name);
		if (module) throw new Error(`Module already defined: ${name}`);
		this.currentModule = [];
		this.modules.set(name, this.currentModule);
	}

	public useModule(name: string) {
		const module = this.modules.get(name);
		if (!module) throw new Error(`Module not found: ${name}`);

		this.currentModule = module;
	}

	public resetModules() {
		const keys = [...this.modules.keys()];
		this.modules.clear();
		// biome-ignore lint/suspicious/useIterableCallbackReturn: <ok>
		keys.forEach((k) => this.modules.set(k, []));
	}

	/** Selects a segment by name and makes it the active segment for subsequent writes. */
	public useSegment(name: string) {
		const seg = this.findSegment(name);
		if (!seg) throw new Error(`Segment not found: ${name}`);

		if (!this.currentModule) throw new Error(`No Module defined for segment: ${name}`);

		if (!this.currentModule.find((s) => s.name === name)) this.currentModule.push(seg);

		// Leaving a segment: remember where its code continues. Selecting it again resumes there, as other assemblers do.
		if (this.currentSegment) this.resumePC.set(this.currentSegment, this.PC.value);

		this.currentSegment = seg;
		this.PC.value = this.resumePC.get(seg) ?? seg.start;

		return this.PC.value;
	}

	/** `.org` and `* =` set an address: a relocatable segment has none until it's loaded. */
	public checkOrg() {
		if (this.currentSegment?.relocatable)
			throw new Error(`Segment '${this.currentSegment.name}' is relocatable: it has no address until it's loaded, so .ORG and * = can't set one.`);
	}

	/** At the start of each pass, every segment starts again from its start address, without fixups. */
	public resetSegmentPositions() {
		this.resumePC.clear();
		for (const segment of this.segments) {
			segment.relocs = [];
			segment.sizeFixups = [];
		}
	}

	/**
	 * Records the fixup of the relocatable `value`, written in `size` bytes at `addr` of the current segment. A segment's size
	 * (`.sizeof`) isn't relocated but patched in by `resolveSizes()`: `written` says how, and by which statement.
	 */
	public addFixup(addr: number, size: number, value: RelocValue, written: { bigEndian?: boolean; at?: Token } = {}) {
		const active = this.currentSegment;
		if (!active) throw new Error(`No active segment for the bytes at $${getHex(addr)}: select a segment with .SEGMENT before emitting code or data.`);
		if (value.kind === "size") {
			active.sizeFixups ??= [];
			active.sizeFixups.push({
				offset: addr - active.start,
				size,
				shift: value.byteShift,
				segment: value.segment,
				delta: value.offset,
				bigEndian: written.bigEndian ?? false,
				at: written.at,
			});
			return;
		}
		active.relocs ??= [];
		active.relocs.push({ offset: addr - active.start, size, shift: value.byteShift ?? 0, segment: value.segment, targetOffset: value.offset });
	}

	/**
	 * Writes the size of each segment where `.sizeof` took it, now that every source is assembled: a segment that grows has
	 * its last size only then. Its bytes were 0 until now.
	 */
	public resolveSizes() {
		for (const holder of this.segments) {
			for (const fixup of holder.sizeFixups ?? []) {
				const target = this.findSegment(fixup.segment);
				if (!target) throw this.sizeError(fixup, `Segment '${fixup.segment}' not found.`);
				const value = target.size + fixup.delta;
				const what = `.sizeof(${fixup.segment})${fixup.delta === 0 ? "" : ` ${fixup.delta < 0 ? "-" : "+"} ${Math.abs(fixup.delta)}`}`;
				const byteTaken = fixup.shift !== undefined;
				const width = byteTaken ? 1 : fixup.size;
				if (value < 0 || (!byteTaken && value >= 2 ** (8 * width)))
					throw this.sizeError(
						fixup,
						`${what} is ${value < 0 ? value : `$${getHex(value)}`}: it doesn't fit in the ${width} byte${width === 1 ? "" : "s"} it's written in.`,
					);
				const taken = Math.floor(value / 2 ** (fixup.shift ?? 0));
				const bytes: number[] = [];
				for (let i = 0; i < width; i++) bytes.push(Math.floor(taken / 2 ** (8 * i)) & 0xff);
				if (fixup.bigEndian) bytes.reverse();
				bytes.forEach((byte, i) => {
					holder.data[fixup.offset + i] = byte;
				});
			}
		}
	}

	private sizeError(fixup: SizeFixup, message: string): Error {
		return fixup.at ? AsmError.at(message, fixup.at) : new Error(message);
	}

	public writeBytes(addr: number, values: number[]): void {
		const active = this.currentSegment;
		if (!active) throw new Error(`No active segment for the bytes at $${getHex(addr)}: select a segment with .SEGMENT before emitting code or data.`);

		const offset = addr - active.start;
		if (offset < 0)
			throw new Error(
				`Write out of bounds: address $${addr.toString(16).toUpperCase()} is below segment '${active.name}' start $${active.start.toString(16).toUpperCase()}.`,
			);

		// The whole write must fit: the first address past the end is the one reported.
		if ((offset >= active.size || offset + values.length > active.size) && !active.resizable) {
			const outside = active.start + Math.max(offset, active.size);
			throw new Error(
				`Write out of bounds: address $${outside.toString(16).toUpperCase()} outside fixed segment '${active.name}' (start $${active.start.toString(16).toUpperCase()}, size ${active.size}).`,
			);
		}

		// A segment that grows stays in its bank: checked at the write taking it past.
		if (active.resizable) this.checkBank(active, Math.max(active.size, offset + values.length));

		if (offset >= active.data.length) {
			if (!active.resizable) throw new Error(`Internal error: segment '${active.name}' data shorter than declared size and not resizable.`);
			padTo(active.data, offset, active.pad ?? 0);
		}

		// One byte at a time: a spread of `values` passes each as an argument, past V8's limit for a big write.
		for (let i = 0; i < values.length; i++) active.data[offset + i] = values[i] as number;
		if (active.resizable && active.size < active.data.length) active.size = active.data.length;
	}

	/**
	 * Links the segments into a flat binary, each one at its address relative to the lowest one.
	 * Gaps between segments are filled with 0; where segments overlap, the later one wins.
	 * Empty segments are ignored. With a logger, each segment's place in the binary is logged. A relocatable segment
	 * has no address: only a linker script can place it.
	 */
	public rawBinaryLink(segments?: Segment[], logger?: Logger): number[] {
		const segs = (segments ?? this.segments).filter((s) => s.size > 0);
		if (segs.length === 0) return [];
		const relocatable = segs.find((s) => s.relocatable);
		if (relocatable) throw new Error(`Segment '${relocatable.name}' is relocatable: it needs a linker script to place it.`);

		const minStart = Math.min(...segs.map((s) => s.start));
		const maxEnd = Math.max(...segs.map((s) => s.start + s.size));
		if (maxEnd - minStart > this.maxSize) {
			const first = segs.find((s) => s.start === minStart) as Segment;
			const last = segs.find((s) => s.start + s.size === maxEnd) as Segment;
			const what =
				first === last
					? `segment '${first.name}'`
					: `from segment '${first.name}' (${hex(first.start)}) to segment '${last.name}' (${hex(last.start)})`;
			throw new Error(`The output would be ${hex(maxEnd - minStart)} bytes, ${what}: more than the linker's maxSize, ${hex(this.maxSize)}.`);
		}

		logger?.log("\n--- Linker ---");

		const out: number[] = Array.from({ length: maxEnd - minStart }, () => 0);
		for (const s of segs) {
			const offset = s.start - minStart;

			logger?.log(`- ${s.name} offset: $${getHex(offset)} addr: $${getHex(s.start)} size: $${getHex(s.size)} len: $${getHex(s.data.length)}`);

			const pad = s.pad ?? 0;
			for (let i = 0; i < s.size; i++) {
				if (i < s.data.length) out[offset + i] = s.data[i] ?? pad;
				else out[offset + i] = pad;
			}
		}
		return out;
	}

	public setEndianess(endianess: "little" | "big") {
		this.isLittleEndian = endianess === "little";
	}

	/** The byte order set by the linker script's .ENDIAN. Default: little. */
	public get endianness(): Endianness {
		return this.isLittleEndian ? "little" : "big";
	}

	/**
	 * `.OUTPUT`: names the output being written, while it has no name, or else starts another one. The name of an
	 * output already started goes back to it: only the name, its size is given once.
	 */
	public setOutputFile(filename: string, fixedSize?: number, pad?: number, maxSize?: number) {
		const started = this.outputs.find((output) => output.image.name === filename);
		if (started) {
			if (fixedSize !== undefined || maxSize !== undefined)
				throw new Error(`Output '${filename}' is already defined: to write to it again, give its name alone, without FIXED or MAX.`);
			this.selectOutput(started);
			return;
		}

		const [what, size] = fixedSize !== undefined ? ["FIXED", fixedSize] : ["MAX", maxSize];
		if (size !== undefined && size > this.maxSize) throw new Error(`.OUTPUT ${what} ${hex(size)} is more than the linker's maxSize, ${hex(this.maxSize)}.`);

		let output = this.currentOutput;
		if (output.image.name !== "") {
			output = newOutput();
			this.outputs.push(output);
			this.selectOutput(output);
		}
		const image = output.image;
		image.name = filename;
		if (fixedSize !== undefined) {
			image.size = fixedSize;
			image.pad = pad;
			image.resizable = false;
		}
		if (maxSize !== undefined) image.size = maxSize;
	}

	/** What follows is written, after what is there, in this output. */
	private selectOutput(output: Output) {
		this.currentOutput = output;
		this.currentSegment = output.image;
		this.PC.value = output.image.data.length;
	}

	/** The output files the last `link()` wrote, in the order the script named them. */
	public get outputFiles(): Segment[] {
		return this.outputs.map((output) => output.image);
	}

	/** The segment the linker script writes to. */
	private activeSegment(): Segment {
		if (!this.currentSegment) throw new Error("Internal error: no active segment.");
		return this.currentSegment;
	}

	/**
	 * Writes the bytes after what was written last, in the output or the section. At `offset` of the output instead,
	 * over it once it is complete, without moving `.PC`.
	 */
	private write(bytes: number[], offset?: number) {
		if (offset !== undefined) {
			this.checkOffset(offset, bytes.length);
			this.currentOutput.sections.push({ name: "", start: offset, size: 0, data: bytes });
			return;
		}
		const segment = this.activeSegment();
		this.checkOffset(segment.start + segment.data.length, bytes.length);
		// Not push(...bytes): a big write would pass more arguments than V8 takes.
		for (const byte of bytes) segment.data.push(byte);
		this.PC.value += bytes.length;
	}

	private writeNumber(value: number, bits: 8 | 16 | 32, offset?: number) {
		const bytes: number[] = [];
		pushNumber(bytes, value, bits, this.isLittleEndian);
		this.write(bytes, offset);
	}

	/** `length` bytes written at `offset` of the output: not before its start, nor past its `maxSize`. */
	private checkOffset(offset: number, length: number) {
		if (offset < 0) throw new Error(`Invalid offset ${offset}: it can't be negative.`);
		if (offset + length <= this.maxSize) return;
		const max = hex(this.maxSize);
		if (length === 0) throw new Error(`Offset ${hex(offset)} is past the linker's maxSize, ${max}.`);
		throw new Error(`Writing ${hex(length)} byte${length === 1 ? "" : "s"} at ${hex(offset)} takes the output past the linker's maxSize, ${max}.`);
	}

	public emitString(value: string, offset?: number) {
		this.write(stringToBytes(value, "Invalid write string directive -"), offset);
	}
	public emitByte(value: number, offset?: number) {
		this.writeNumber(value, 8, offset);
	}
	public emitWord(value: number, offset?: number) {
		this.writeNumber(value, 16, offset);
	}
	public emitLong(value: number, offset?: number) {
		this.writeNumber(value, 32, offset);
	}
	public emitBytes(value: number[], offset?: number) {
		this.write(value, offset);
	}

	public emitSegment(name: string, offset?: number) {
		const seg = this.findSegment(name);
		if (!seg) throw new Error(`Segment not found: ${name}`);

		this.write(segmentBytes(seg), offset);
		seg.emitted = true;
	}

	/** Every segment of the module, one after the other, in the order they were first used. */
	public emitModule(name: string, offset?: number) {
		const module = this.modules.get(name);
		if (!module) throw new Error(`Module not found: ${name}`);

		this.write(module.flatMap(segmentBytes), offset);
		for (const segment of module) segment.emitted = true;
		this.emittedModules.add(name);
	}

	public link(script: string, logger: Logger) {
		const lister = new NullLister();
		const symbolTable = new PASymbolTable(lister, (source): DefinitionSite => errorLocator.definitionSite(source));
		const parser = new Parser(new EventEmitter());
		if (this.fileHandler) this.streamManager = new StreamManager(this.fileHandler, parser);

		const macroHandler = new MacroHandler(parser, symbolTable, lister);
		const evaluator = new ExpressionEvaluator(symbolTable, {
			resolveSysValue: (nameToken) => this.resolveSysValue(nameToken),
			findSegment: (name) => this.findSegment(name),
			findSourceSymbol: (name) => this.findSourceSymbol?.(name),
			isMacroDefined: (name) => macroHandler.isDefined(name),
		});

		/** The first token of the statement being linked: where its errors are located. */
		let statementToken: Token | undefined;
		const errorLocator = new ErrorLocator(parser, macroHandler, () => statementToken, this.streamManager);
		const runtime: DirectiveRuntime = {
			parser,
			symbolTable,
			evaluator,
			logger,
			lister,
			linker: this,
			macroHandler,
			// A link script has no .option
			option: (name) => DEFAULT_OPTIONS[name],
			localOptions: () => DEFAULT_OPTIONS,
			warn: (message, position) => logger.warn(errorLocator.warning(message, position)),
			currentStatement: () => statementToken,
			// A link script's labels are its own: none of them is a struct's.
			lineLabel: () => undefined,
			definitionSite: (position) => errorLocator.definitionSite(position),
			includeSites: (position) => errorLocator.includeSites(position),
		};
		const dispatcher = new Dispatcher(runtime);

		this.selectOutput(this.outputs[0] as Output);
		this.PC.value = 0;

		runtime.logger.log("--- Linker Begin ---\n");

		parser.lexer.commentChar = "#";
		if (this.streamManager && this.fileHandler) {
			this.streamManager.start(script, this.fileHandler.fullpath, this.fileHandler.filename);
		} else {
			parser.start(script);
		}

		let currentLabel: string | undefined;

		try {
			while (parser.tokenStreamStack.length > 0) {
				const token = parser.next();
				// If no token or EOF, pop the active stream
				if (!token || token.type === "EOF") {
					const poppedStream = parser.popTokenStream(false);
					if (parser.tokenStreamStack.length === 0) break;
					if (poppedStream) parser.emitter.emit(`endOfStream:${poppedStream.id}`);
					continue;
				}
				// `name = value` is one statement, from its name.
				const isAssignment =
					token.type === "OPERATOR" && token.value === "=" && statementToken?.type === "IDENTIFIER" && statementToken.line === token.line;
				if (!isAssignment) statementToken = token;

				switch (token.type) {
					case "DOT": {
						const directiveToken = parser.next() as ScalarToken;
						if (directiveToken?.type !== "IDENTIFIER")
							throw AsmError.at(`Expected a directive name after '.', got '${directiveToken.value}'.`, directiveToken);
						parser.checkDirectiveSpacing(token, directiveToken);

						const directiveContext: DirectiveContext = {
							filename: this.streamManager?.currentFilepath ?? "linker",
							PC: this.PC,
							currentLabel,
							macroArgs: (parser.tokenStreamStack[parser.tokenStreamStack.length - 1] as StreamState).macroArgs,
							emitbytes: (bytes: number[]) => {
								this.emitBytes(bytes);
							},
							readSourceFile: this.fileHandler?.readSourceFile.bind(this.fileHandler),
						};
						if (!dispatcher.dispatch(directiveToken, directiveContext))
							throw AsmError.at(`Syntax error - Unexpected directive '${directiveToken.value}'`, directiveToken);
						break;
					}
					case "IDENTIFIER":
						if (runtime.macroHandler.isMacro(token.value)) {
							runtime.macroHandler.expandMacro(token);
							break;
						}
						currentLabel = token.value;
						break;

					case "OPERATOR":
						if (token.value === "=" && currentLabel) {
							const directiveContext: DirectiveContext = {
								filename: this.streamManager?.currentFilepath ?? "linker",
								PC: this.PC,
								currentLabel,
								macroArgs: (parser.tokenStreamStack[parser.tokenStreamStack.length - 1] as StreamState).macroArgs,
								emitbytes: (_bytes: number[]) => {},
							};
							if (!dispatcher.dispatch(token, directiveContext)) throw AsmError.at(`Syntax error - Unexpected directive '${token.value}'`, token);
							break;
						}
						break;

					default:
						throw AsmError.at(`Syntax error - Unexpected ${token.type} '${token.value}'`, token);
				}
			}

			// What follows is about the whole output, not a statement.
			statementToken = undefined;

			for (const { image, sections } of this.outputs) {
				const data = image.data;
				const pad = image.pad ?? 0;
				// Up to its FIXED size, then up to each section past its end.
				if (!image.resizable) padTo(data, image.size, pad);
				for (const section of sections) {
					padTo(data, section.start, pad);
					data.splice(section.start, section.data.length, ...section.data);
				}

				if (data.length > image.size)
					throw new Error(`Output file is too large. Max size is ${image.size} bytes, but the linker output is ${data.length} bytes`);
			}
		} catch (e) {
			throw errorLocator.toAsmError(e);
		}

		for (const { image } of this.outputs) runtime.logger.log(`\nOUTPUT FILE: ${image.name}`);
		runtime.logger.log("\n--- Linker End ---");

		return (this.outputs[0] as Output).image;
	}
	private resolveSysValue(nameToken: Token) {
		switch (nameToken.value) {
			case "PC":
				return this.PC.value;

			case "SEGMENT":
				return this.currentSegment;

			case "FILENAME":
				return this.streamManager?.currentFilename ?? this.currentOutput.image.name;

			case "IMAGE_END":
				return this.currentOutput.image.resizable ? this.currentOutput.image.data.length : this.currentOutput.image.size;

			case "MODULES_LIST": {
				const modulesHybrid = [];
				for (const [name, segments] of this.modules.entries()) {
					const size = segments.reduce((acc, seg) => acc + seg.size, 0);
					modulesHybrid.push({ name, segments, size });
				}
				return modulesHybrid;
			}

			case "SEGMENTS_LIST": {
				return this.segments;
			}

			case "UNWRITTEN_SEGMENTS":
				return this.segments.filter((s) => !s.emitted);

			case "UNWRITTEN_MODULES": {
				const unwrittenModules = [];
				for (const [name, segments] of this.modules.entries()) {
					if (this.emittedModules.has(name)) continue;
					const size = segments.reduce((acc, seg) => acc + seg.size, 0);
					unwrittenModules.push({ name, segments, size });
				}
				return unwrittenModules;
			}

			default:
				throw AsmError.at(`Unknown system variable: ${nameToken.value}.`, nameToken);
		}
	}
}

/** A segment's bytes: a fixed segment is padded to its size. */
function segmentBytes(segment: Segment): number[] {
	const bytes = [...segment.data];
	if (!segment.resizable) padTo(bytes, segment.size, segment.pad ?? 0);
	return bytes;
}

/** Pads `data` with `value` up to `length`, if it's shorter. */
function padTo(data: number[], length: number, value: number) {
	while (data.length < length) data.push(value);
}
