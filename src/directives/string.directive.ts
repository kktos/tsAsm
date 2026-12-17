import type { Endianness } from "../cpu/cpuhandler.interface";
import type { ScalarToken } from "../shared/lexer/lexer.class";
import { undefinedSymbolName } from "../utils/symbol.utils";
import type { DirectiveContext, DirectiveRuntime, IDirective } from "./directive.interface";
import { readListElement } from "./list-element";

export type StringFormat = "TEXT" | "CSTR" | "PSTR" | "PSTRL";

export class StringDirective implements IDirective {
	public isBlockDirective = false;
	public isRawDirective = false;

	constructor(
		private readonly runtime: DirectiveRuntime,
		private readonly format: StringFormat,
		/** The current CPU's byte order, for the .PSTRL length (.cpu can change it). */
		private readonly getEndianness: () => Endianness,
	) {}

	public handlePassOne(directive: ScalarToken, context: DirectiveContext) {
		context.PC.value += this.calculateSize(directive, context);
	}

	public handlePassTwo(directive: ScalarToken, context: DirectiveContext) {
		const strings = this.getStrings(directive, context);
		const bytes = this.encodeData(directive, strings, context);

		this.runtime.lister.bytes({
			addr: context.PC.value,
			bytes,
			text: `.${directive.value.toLowerCase()} ${strings.map((s) => `"${s}"`).join(" ")}`,
			hasText: true,
		});

		context.emitbytes(bytes);
	}

	private getStrings(directive: ScalarToken, context: DirectiveContext): string[] {
		const strings: string[] = [];

		while (!this.runtime.parser.isEOS()) {
			const { tokens, values } = readListElement(this.runtime, directive, context);
			for (const value of values) {
				// A symbol defined later is unknown in pass 1, where the string's length is needed to place what follows.
				if (value === null)
					throw new Error(
						`.${directive.value}: ${undefinedSymbolName(tokens, context, this.runtime.symbolTable)} must be defined before it is used here (its length is needed to place what follows).`,
					);
				if (typeof value !== "string") throw new Error(`.${directive.value} expression must evaluate to a string.`);
				strings.push(value);
			}
			if (!this.runtime.parser.is("COMMA")) break;
			this.runtime.parser.next();
		}

		return strings;
	}

	/** The first symbol of the expression that isn't defined yet, looking into the arguments of macro parameters. */

	private calculateSize(directive: ScalarToken, context: DirectiveContext): number {
		const strings = this.getStrings(directive, context);
		let totalSize = 0;
		for (const str of strings) {
			totalSize += this.runtime.evaluator.stringBytes(str, `.${directive.value}:`, context, directive).length;
			switch (this.format) {
				case "CSTR":
					totalSize += 1;
					break;
				case "PSTR":
					totalSize += 1;
					break;
				case "PSTRL":
					totalSize += 2;
					break;
			}
		}
		return totalSize;
	}

	private encodeData(directive: ScalarToken, strings: string[], context: DirectiveContext): number[] {
		const outputBytes: number[] = [];

		for (const str of strings) {
			const chars = this.runtime.evaluator.stringBytes(str, `.${directive.value}:`, context, directive);

			switch (this.format) {
				case "TEXT":
					outputBytes.push(...chars);
					break;
				case "CSTR":
					outputBytes.push(...chars, 0);
					break;
				case "PSTR":
					if (chars.length > 255) throw new Error(".PSTR string length cannot exceed 255 bytes.");
					outputBytes.push(chars.length, ...chars);
					break;
				case "PSTRL": {
					if (chars.length > 65535) throw new Error(".PSTRL string length cannot exceed 65535 bytes.");
					const length = [chars.length & 0xff, (chars.length >> 8) & 0xff];
					outputBytes.push(...(this.getEndianness() === "big" ? length.reverse() : length), ...chars);
					break;
				}
			}
		}
		return outputBytes;
	}
}
