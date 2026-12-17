import { notRelocatable, RelocValue } from "../assembler/reloc-value.class";
import { StructArrayLengthError, StructArrayType, type StructField, type StructLayout, StructType } from "../assembler/struct-type.class";
import type { SymbolValue } from "../assembler/symbol.class";
import type { Endianness } from "../cpu/cpuhandler.interface";
import type { ScalarToken, Token } from "../shared/lexer/lexer.class";
import { AsmError } from "../utils/error.utils";
import { getHex } from "../utils/hex.util";
import { assertFitsInBytes } from "../utils/number.utils";
import { findTopLevelComma, nestingDelta, tokenText } from "../utils/token.utils";
import { elementBytes, fieldByteSequence, relocatableElement } from "./data-element";
import type { DirectiveContext, DirectiveRuntime, IDirective } from "./directive.interface";

/** The arguments of a `.res`: its count, its filler after a comma, and the values of its struct's fields in `{ }` after the count. */
type FillArguments = { countTokens: Token[]; fillerTokens: Token[] | null; values?: { brace: Token; tokens: Token[] } };

/** The most bytes one `.fill` or `.align` writes: 1 MB. The bytes are built in memory, and hundreds of MB crashed Node. */
export const MAX_FILL = 0x100000;

export class FillDirective implements IDirective {
	public isBlockDirective = false;
	public isRawDirective = false;

	constructor(
		private readonly runtime: DirectiveRuntime,
		/** The current CPU's byte order, for the values of a struct's fields (.cpu can change it). */
		private readonly getEndianness: () => Endianness,
	) {}

	public handlePassOne(directive: ScalarToken, context: DirectiveContext): void {
		const { countTokens } = this.readArguments(directive);

		if (countTokens.length > 0) {
			let byteCount: number | null;
			try {
				byteCount = this.count(directive, countTokens, context).count;
			} catch (e) {
				if (e instanceof StructArrayLengthError) throw e;
				// Error evaluating in pass one, but we must continue. Assume 0 size.
				this.runtime.warn(`Could not evaluate the .FILL count: ${e instanceof Error ? e.message : e}`);
				return;
			}
			// A symbol defined later: assume 0 size, pass 2 will know.
			if (byteCount === null) return;
			this.assertValidCount(byteCount, directive);

			context.PC.value += byteCount;
			this.runtime.lister.directive(directive, `<${byteCount} bytes>`);
		}
	}

	public handlePassTwo(directive: ScalarToken, context: DirectiveContext): void {
		const { countTokens, fillerTokens, values } = this.readArguments(directive);
		const { count, struct } = this.count(directive, countTokens, context);
		this.assertValidCount(count, directive);

		// No comma, no filler: 0. A comma with nothing after it is `Missing expression.`, as `.db 1,`.
		const fillerValue = fillerTokens ? this.runtime.evaluator.evaluateAsNumber(fillerTokens, context) : 0;
		assertFitsInBytes(fillerValue, 1, `.${directive.value} value:`);

		if (values && struct instanceof StructArrayType)
			throw AsmError.at("Struct arrays take field defaults and a filler byte. Initializers require a single struct.", values.brace);
		if (values && !struct)
			throw AsmError.at(`Values in { } are a struct's fields: .${directive.value} ${tokensText(countTokens)} reserves no struct.`, values.brace);

		if (count === null) return;
		const byteValue = fillerValue & 0xff;
		const bytes = Array.from({ length: count }, () => byteValue);
		const addr = context.PC.value;
		if (struct instanceof StructType && values) this.writeFields(bytes, struct, values.tokens, 0, { ...context, addr });
		else if (struct && count > 0) this.writeDefaults(bytes, struct, 0, addr);

		if (count > 0) {
			context.emitbytes(bytes);

			this.runtime.lister.directiveWithBytes({
				addr,
				bytes,
				pragma: directive,
				params: [count as SymbolValue, fillerValue as SymbolValue] as SymbolValue[][],
				hasText: false,
			});
		}
	}

	/**
	 * The byte count: a number, or a struct, its size, making the label on the line an instance of it (`player: .res Sprite`).
	 * Null in pass 1 when it's defined later.
	 */
	private count(directive: ScalarToken, countTokens: Token[], context: DirectiveContext): { count: number | null; struct?: StructLayout } {
		const value = this.runtime.evaluator.evaluate(countTokens, { ...context, allowStructArray: true });
		if (!(value instanceof StructType || value instanceof StructArrayType)) return { count: this.runtime.evaluator.asNumber(notRelocatable(value)) };
		const label = this.runtime.lineLabel(directive);
		if (label) this.runtime.symbolTable.setStruct(label, value);
		return { count: StructType.sizeOf(value), struct: value };
	}

	/**
	 * Writes explicit values and defaults at their field offsets. The filler covers padding and any remaining bytes.
	 */
	private writeFields(bytes: number[], struct: StructType, tokens: Token[], elementOffset: number, context: DirectiveContext & { addr: number }) {
		const given = new Set<string>();
		for (const { nameToken, name, valueTokens } of fieldValues(tokens)) {
			let field: StructField;
			try {
				field = StructType.fieldOf(struct, name);
			} catch (e) {
				throw AsmError.at((e as Error).message, nameToken);
			}
			if (given.has(name)) throw AsmError.at(`Field '${name}' is given twice.`, nameToken);
			given.add(name);

			const at = valueTokens[0] as Token;
			const offset = elementOffset + field.offset;
			if (field.kind === "struct") {
				if (field.layout instanceof StructArrayType) throw AsmError.at(`Struct array field '${name}' takes its type's defaults.`, nameToken);
				if (at.type !== "LBRACE") throw AsmError.at(`Nested struct field '${name}' needs its values in { }.`, at);
				this.writeFields(bytes, field.layout, nestedFields(valueTokens), offset, context);
				continue;
			}
			const brace = valueTokens.find((token) => token.type === "LBRACE");
			if (brace) throw AsmError.at("Unexpected '{' in the fields' values.", brace);
			let fieldBytes: number[];
			try {
				const value = this.runtime.evaluator.evaluate(valueTokens, context);
				fieldBytes = this.fieldBytes(struct, field, value, at, context.addr + offset);
			} catch (e) {
				// A value that doesn't fit, or isn't a number: located at it, not at the statement.
				throw e instanceof AsmError || !(e instanceof Error) ? e : AsmError.at(e.message, at);
			}
			fieldBytes.forEach((byte, index) => {
				bytes[offset + index] = byte;
			});
		}
		this.writeDefaults(bytes, struct, elementOffset, context.addr, given);
	}

	private writeDefaults(bytes: number[], layout: StructLayout, elementOffset: number, addr: number, given?: ReadonlySet<string>) {
		if (StructType.sizeOf(layout) === 0) return;
		if (layout instanceof StructArrayType) {
			const stride = StructType.sizeOf(layout.element);
			for (let index = 0; index < layout.length; index++) this.writeDefaults(bytes, layout.element, elementOffset + index * stride, addr);
			return;
		}

		for (const field of StructType.fieldsOf(layout)) {
			if (given?.has(field.name)) continue;
			const offset = elementOffset + field.offset;
			if (field.kind === "struct") {
				this.writeDefaults(bytes, field.layout, offset, addr);
				continue;
			}
			const { defaultValue } = field;
			if (!defaultValue) continue;
			if ("fill" in defaultValue) {
				bytes.fill(defaultValue.fill, offset, offset + field.size);
				continue;
			}
			const fieldBytes =
				"bytes" in defaultValue ? defaultValue.bytes : this.fieldBytes(layout, field, defaultValue.value, defaultValue.at, addr + offset);
			fieldBytes.forEach((byte, index) => {
				bytes[offset + index] = byte;
			});
		}
	}

	/** The bytes of `value` in `field`, written at `addr`: a relocatable address in a number field gets its fixup. */
	private fieldBytes(struct: StructType, field: Exclude<StructField, { kind: "struct" }>, value: SymbolValue, at: Token, addr: number): number[] {
		const description = `Field '${field.name}' of ${StructType.nameOf(struct)}:`;
		const endianness = this.getEndianness();

		if (field.kind === "number") {
			if (value instanceof RelocValue) return relocatableElement(this.runtime.linker, value, { size: field.size, endianness, addr }, description, at);
			const number = this.runtime.evaluator.asNumber(value) as number;
			assertFitsInBytes(number, field.size, description);
			return elementBytes(number, field.size, endianness);
		}

		return fieldByteSequence(this.runtime.evaluator, value, field.size, description, at);
	}

	private assertValidCount(count: number | null, directive: ScalarToken) {
		if (!Number.isInteger(count) || (count as number) < 0)
			throw new Error(`.${directive.value} count: ${count} isn't a whole number of bytes (0 or more).`);
		if ((count as number) > MAX_FILL)
			throw new Error(
				`.${directive.value} count: $${getHex(count as number, 1)} is more than $${getHex(MAX_FILL, 1)} bytes (1 MB): split it into several .FILL.`,
			);
	}

	/**
	 * The count, optional field values opening on the directive's line, and an optional filler on the closing brace's line.
	 */
	private readArguments(directive: ScalarToken): FillArguments {
		const parser = this.runtime.parser;
		const tokens = parser.getInstructionTokens(directive);
		const commaIndex = findTopLevelComma(tokens);
		const countTokens = commaIndex === -1 ? tokens : tokens.slice(0, commaIndex);
		const fillerTokens = commaIndex === -1 ? null : tokens.slice(commaIndex + 1);

		const brace = parser.peek();
		if (brace?.type !== "LBRACE" || brace.line !== directive.line) return { countTokens, fillerTokens };
		if (fillerTokens) throw AsmError.at(`The fields' values come before the filler: .${directive.value} <struct> { … }, <filler>.`, brace);
		parser.advance();

		const valueTokens: Token[] = [];
		let close: Token;
		let depth = 1;
		while (true) {
			const token = parser.peek();
			if (!token || token.type === "EOF") throw AsmError.at("Missing '}' after the struct's field values.", brace);
			parser.advance();
			if (token.type === "LBRACE") depth++;
			if (token.type === "RBRACE" && --depth === 0) {
				close = token;
				break;
			}
			valueTokens.push(token);
		}

		const after = parser.getInstructionTokens(close);
		const next = parser.peek();
		if (after[0] && after[0].type !== "COMMA") throw AsmError.at(`Unexpected '${tokenText(after[0])}' after the fields' values.`, after[0]);
		if (next?.line === close.line && next.type === "LBRACE") {
			const where = after.length ? "the filler" : "the fields' values";
			throw AsmError.at(`Unexpected '{' after ${where}.`, next);
		}

		return { countTokens, fillerTokens: after.length ? after.slice(1) : null, values: { brace, tokens: valueTokens } };
	}
}

/** The fields' values in `{ }`, `name: value` separated by commas with an optional trailing comma. */
function* fieldValues(tokens: Token[]) {
	let start = 0;
	let braceDepth = 0;
	let bracketDepth = 0;
	for (let index = 0; index <= tokens.length; index++) {
		const token = tokens[index];
		if (token) {
			if (token.type === "LBRACE") braceDepth++;
			if (token.type === "RBRACE") braceDepth--;
			if (braceDepth === 0) bracketDepth += nestingDelta(token);
			if (token.type !== "COMMA" || braceDepth !== 0 || bracketDepth > 0) continue;
		} else if (start === index) {
			break;
		}

		const nameToken = tokens[start] as Token;
		if (start === index) throw AsmError.at("Missing a field's value before ','.", nameToken);
		if (nameToken.type !== "LABEL") throw AsmError.at(`Expected a field's name and a colon, as 'x: 10', at '${tokenText(nameToken)}'.`, nameToken);
		const name = (nameToken.raw as string | undefined) ?? (nameToken.value as string);
		const valueTokens = tokens.slice(start + 1, index);
		if (valueTokens.length === 0) throw AsmError.at(`Missing the value of field '${name}'.`, nameToken);
		yield { nameToken, name, valueTokens };
		start = index + 1;
	}
}

/** Read the nested initializer's braces as one field value. */
function nestedFields(tokens: Token[]): Token[] {
	let depth = 0;
	for (const [index, token] of tokens.entries()) {
		if (token.type === "LBRACE") depth++;
		if (token.type === "RBRACE" && --depth === 0) {
			const extra = tokens[index + 1];
			if (extra) throw AsmError.at(`Unexpected '${tokenText(extra)}' after the nested field's values.`, extra);
			return tokens.slice(1, index);
		}
	}
	throw AsmError.at("Missing '}' after the nested field's values.", tokens[0] as Token);
}

/** The tokens as written, for a message. */
function tokensText(tokens: Token[]): string {
	return tokens.map(tokenText).join(" ");
}
