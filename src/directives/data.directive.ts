import { RelocValue } from "../assembler/reloc-value.class";
import type { SymbolValue } from "../assembler/symbol.class";
import type { Endianness } from "../cpu/cpuhandler.interface";
import type { ScalarToken, Token } from "../shared/lexer/lexer.class";
import { AsmError } from "../utils/error.utils";
import { assertFitsInBytes } from "../utils/number.utils";
import { checkRelocatableElement, elementBytes, relocatableElement } from "./data-element";
import type { DirectiveContext, DirectiveRuntime, IDirective } from "./directive.interface";
import { readListElement } from "./list-element";

export class DataDirective implements IDirective {
	public isBlockDirective = false;
	public isRawDirective = false;

	constructor(
		private readonly runtime: DirectiveRuntime,
		private readonly bytesPerElement: number,
		/** The current CPU's byte order, read when the bytes are written (.cpu can change it). */
		private readonly getEndianness: () => Endianness,
	) {}

	public handlePassOne(directive: ScalarToken, context: DirectiveContext) {
		const byteCount = this.calculateDirectiveSize(directive, context);
		context.PC.value += byteCount;
		this.runtime.lister.directive(directive, `<${byteCount} bytes>`);
	}

	public handlePassTwo(directive: ScalarToken, context: DirectiveContext) {
		const bytes = this.encodeDataDirective(directive, context);
		context.emitbytes(bytes);
	}

	private calculateDirectiveSize(directive: ScalarToken, context: DirectiveContext): number {
		let totalSize = 0;

		while (true) {
			const { tokens, values } = readListElement(this.runtime, directive, context, true);
			if (tokens.length === 0) break;

			for (const value of values) {
				switch (typeof value) {
					case "object": {
						// null: not known yet, a number or a string later
						if (value instanceof RelocValue) checkRelocatableElement(value, this.bytesPerElement, `.${directive.value} value:`, tokens[0] as Token);
						else if (value !== null) throw this.notData(directive, value, tokens);
						totalSize += this.bytesPerElement;
						break;
					}
					case "string": {
						totalSize +=
							this.runtime.evaluator.stringBytes(value, `.${directive.value} value:`, context, tokens[0] as Token).length * this.bytesPerElement;
						break;
					}
					case "number": {
						totalSize += this.bytesPerElement;
						break;
					}
					default:
						throw new Error(`Unexpected value type ${typeof value}.`);
				}
			}

			if (this.runtime.parser.isEOS() || !this.runtime.parser.is("COMMA")) break;

			this.runtime.parser.advance();
		}

		return totalSize;
	}

	private encodeDataDirective(directive: ScalarToken, context: DirectiveContext): number[] {
		const outputBytes: number[] = [];
		const params: SymbolValue[] = [];
		let hasText = false;

		while (true) {
			const { tokens, values } = readListElement(this.runtime, directive, context, true);
			if (tokens.length === 0) break;

			for (const value of values) {
				switch (typeof value) {
					case "string": {
						// One element per character: .dw "AB" is .dw "A", "B".
						for (const code of this.runtime.evaluator.stringBytes(value, `.${directive.value} value:`, context, tokens[0] as Token))
							outputBytes.push(...this.elementBytes(code));
						params.push(value);
						hasText = true;
						break;
					}
					case "number": {
						assertFitsInBytes(value, this.bytesPerElement, `.${directive.value} value:`);
						outputBytes.push(...this.elementBytes(value));
						params.push(value);
						break;
					}
					case "object":
						if (value instanceof RelocValue) {
							outputBytes.push(...this.relocatableBytes(directive, value, tokens, context.PC.value + outputBytes.length));
							params.push(value);
							break;
						}
						// An array defined after the directive was null in pass 1, counted as one element.
						if (value !== null) throw this.notData(directive, value, tokens);
						break;
				}
			}

			if (this.runtime.parser.isEOS() || !this.runtime.parser.is("COMMA")) break;

			this.runtime.parser.advance();
		}

		this.runtime.lister.directiveWithBytes({
			addr: context.PC.value,
			bytes: outputBytes,
			pragma: directive,
			params: params as SymbolValue[][],
			hasText,
		});

		return outputBytes;
	}

	/** The bytes of one element, in the CPU's byte order. */
	private elementBytes(value: number): number[] {
		return elementBytes(value, this.bytesPerElement, this.getEndianness());
	}

	/** The element holding a relocatable value, written at `addr`, and its fixup: see `relocatableElement`. */
	private relocatableBytes(directive: ScalarToken, value: RelocValue, exprTokens: Token[], addr: number): number[] {
		const element = { size: this.bytesPerElement, endianness: this.getEndianness(), addr };
		return relocatableElement(this.runtime.linker, value, element, `.${directive.value} value:`, exprTokens[0] as Token);
	}

	/** Only numbers and strings are data: an array or an object, emitted whole, would hide a missing index or field. */
	private notData(directive: ScalarToken, value: SymbolValue, exprTokens: Token[]) {
		const hint = Array.isArray(value)
			? "an array can't be emitted as is: index it to emit one of its elements, or spread it (...) to emit them all"
			: "an object can't be emitted as is: use one of its fields";
		return AsmError.at(`.${directive.value} value: ${hint}.`, exprTokens[0] as Token);
	}
}
