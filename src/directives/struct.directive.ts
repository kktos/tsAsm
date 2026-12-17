import type { ExpressionEvaluator } from "../assembler/expression";
import type { EvaluationContext } from "../assembler/expression.types";
import type { Assembler } from "../assembler/polyasm";
import { RelocValue } from "../assembler/reloc-value.class";
import { StructArrayType, type StructField, type StructFieldData, type StructLayout, StructType } from "../assembler/struct-type.class";
import type { SymbolValue } from "../assembler/symbol.class";
import type { ILister } from "../helpers/lister.class";
import type { ScalarToken, Token } from "../shared/lexer/lexer.class";
import { AsmError } from "../utils/error.utils";
import { assertFitsInBytes } from "../utils/number.utils";
import { findTopLevelComma, nestingDelta, tokenText } from "../utils/token.utils";
import { checkRelocatableElement, fieldByteSequence } from "./data-element";
import type { DirectiveContext, IDirective } from "./directive.interface";

/** The fields of a fixed size, by their directive. */
const FIXED_SIZES: Record<string, number> = { BYTE: 1, DB: 1, WORD: 2, DW: 2, LONG: 4, DL: 4 };
/** The fields of the size their operand gives. */
const RESERVE = new Set(["RES", "DS", "FILL"]);

const FIELD_KINDS = "a field is .byte, .word, .long or .res <count>";
type LayoutKind = ReturnType<typeof StructType.kindOf>;

/**
 * `.struct <name>` … `.end`: a type, its fields' offsets computed from their sizes. `Sprite.tile` is a field's offset,
 * `.size(Sprite)` its size; `player: .res Sprite` or `enemy = $0300 as Sprite` make symbols of that type (`player.tile`).
 */
export class StructDirective implements IDirective {
	public isBlockDirective = true;
	public isRawDirective = false;

	constructor(
		private readonly assembler: Assembler,
		private readonly lister: ILister,
	) {}

	public handlePassOne(directive: ScalarToken, context: DirectiveContext): void {
		this.define(directive, context);
	}

	public handlePassTwo(directive: ScalarToken, context: DirectiveContext): void {
		this.define(directive, context);
	}

	private define(directive: ScalarToken, context: DirectiveContext) {
		const kind = directive.value === "UNION" ? "union" : "struct";
		const nameToken = this.typeName(directive, kind);
		const name = (nameToken.raw as string | undefined) ?? nameToken.value;
		const body = this.assembler.parser.getDirectiveBlockTokens(directive.value);
		const struct = this.build(name, kind, body, context);

		const symbolTable = this.assembler.symbolTable;
		if (this.assembler.pass === 1)
			symbolTable.defineConstant(nameToken.value, struct, { filename: context.filename, line: nameToken.line, column: nameToken.column });
		else symbolTable.updateSymbol(nameToken.value, struct);

		this.lister.directive(directive, name);
	}

	/** The struct's name, on the directive's line: a word on the next line is the body's. */
	private typeName(directive: ScalarToken, kind: LayoutKind): ScalarToken {
		const token = this.assembler.parser.peek();
		if (!token || token.type === "EOF" || token.line !== directive.line) throw AsmError.at(`A ${kind} needs a name.`, directive);
		if (token.type !== "IDENTIFIER") throw AsmError.at(`A ${kind} needs a name.`, token);
		this.assembler.parser.advance();
		const [extra] = this.assembler.parser.getInstructionTokens(directive);
		if (extra) throw AsmError.at(`Unexpected '${tokenText(extra)}' after the ${kind}'s name.`, extra);
		return token as ScalarToken;
	}

	/** Struct fields are consecutive. Union fields all start at offset zero. */
	private build(name: string, kind: LayoutKind, body: Token[], context: DirectiveContext): StructType {
		const fields: StructField[] = [];
		const seen = new Set<string>();
		let size = 0;
		const addField = (field: StructField, at: Token) => {
			if (seen.has(field.name)) throw AsmError.at(`Field '${field.name}' is defined twice in ${kind} ${name}.`, at);
			seen.add(field.name);
			fields.push(field);
		};

		let start = 0;
		while (start < body.length) {
			const at = body[start] as Token;
			if (at.type === "DOT" && body[start + 1]?.type === "IDENTIFIER" && body[start + 1]?.value === "UNION") {
				if (kind === "union") throw AsmError.at("An inline union is only allowed in a struct.", at);
				const open = body[start + 2];
				if (open?.type !== "LBRACE") throw AsmError.at("An inline union needs a braced body.", at);
				let close = start + 3;
				while (close < body.length && body[close]?.type !== "RBRACE") close++;
				if (close === body.length) throw AsmError.at("Missing '}' after the inline union's members.", open);
				const next = body[close + 1];
				if (next && next.line === body[close]?.line) throw AsmError.at(`Unexpected '${tokenText(next)}' after the inline union.`, next);
				const inline = this.build(name, "union", body.slice(start + 3, close), context);
				for (const field of StructType.fieldsOf(inline)) addField({ ...field, offset: size, unionGroup: start }, at);
				size += StructType.sizeOf(inline);
				start = close + 1;
				continue;
			}
			let end = start + 1;
			while (body[end]?.line === at.line) end++;
			const { name: fieldName, ...field } = this.field(name, kind, body.slice(start, end), context);
			if (fieldName !== undefined) addField({ name: fieldName, offset: kind === "union" ? 0 : size, ...field }, at);
			size = kind === "union" ? Math.max(size, field.size) : size + field.size;
			start = end;
		}

		return new StructType(name, fields, size, kind);
	}

	/** A line of the body: an optional name, and a directive giving its size and any default. */
	private field(typeName: string, layoutKind: LayoutKind, line: Token[], context: DirectiveContext): StructFieldData & { name?: string } {
		const first = line[0] as Token;
		const hasName = first.type === "IDENTIFIER" || first.type === "LABEL";
		const name = hasName ? ((first.raw as string | undefined) ?? (first.value as string)) : undefined;
		const dot = line[hasName ? 1 : 0];
		const directive = line[hasName ? 2 : 1];

		if (!dot) throw AsmError.at(`The field '${name}' has no size: ${FIELD_KINDS}.`, first);
		if (dot.type !== "DOT" || directive?.type !== "IDENTIFIER")
			throw AsmError.at(`Unexpected '${tokenText(dot)}' in a ${layoutKind}: ${FIELD_KINDS}.`, dot);

		const kind = directive.value as string;
		const operand = line.slice(hasName ? 3 : 2);
		const written = `.${directive.raw ?? kind.toLowerCase()}`;

		const fixed = FIXED_SIZES[kind];
		if (fixed !== undefined) {
			const [at] = operand;
			if (!at) return { name, size: fixed, kind: "number" };
			if (layoutKind === "union") throw AsmError.at("A union member cannot declare a default value.", at);
			if (name === undefined) throw AsmError.at("A default value needs a named struct field.", at);
			const description = `Field '${name}' of ${typeName}:`;
			const defaultValue = this.readDefault(operand, fixed, "number", description, at, context);
			return { name, size: fixed, kind: "number", defaultValue };
		}

		if (!RESERVE.has(kind)) throw AsmError.at(`${written} can't be in a ${layoutKind}: ${FIELD_KINDS}.`, directive);
		const commaIndex = findTopLevelComma(operand);
		if (layoutKind === "union" && commaIndex !== -1) throw AsmError.at("A union member cannot declare a default value.", operand[commaIndex] as Token);
		const countTokens = commaIndex === -1 ? operand : operand.slice(0, commaIndex);
		const count = this.readReservation(written, directive, countTokens, context);
		if (typeof count !== "number") {
			if (commaIndex !== -1) throw AsmError.at("An embedded struct field takes its type's defaults.", operand[commaIndex] as Token);
			return { name, size: StructType.sizeOf(count), kind: "struct", layout: count };
		}
		const size = count;
		if (commaIndex === -1) return { name, size, kind: "bytes" };

		const comma = operand[commaIndex] as Token;
		if (name === undefined) throw AsmError.at("A default value needs a named struct field.", comma);
		const defaultTokens = operand.slice(commaIndex + 1);
		const [at] = defaultTokens;
		if (!at) throw AsmError.at(`Missing the default value of field '${name}'.`, comma);
		const description = `Field '${name}' of ${typeName}:`;
		const defaultValue = this.readDefault(defaultTokens, size, "bytes", description, at, context);
		return { name, size, kind: "bytes", defaultValue };
	}

	/** Resolve defaults in the declaration's scope and validate them even if every instance overrides them. */
	private readDefault(tokens: Token[], size: number, kind: "number" | "bytes", description: string, at: Token, context: DirectiveContext) {
		try {
			const evaluator = this.assembler.expressionEvaluator;
			const value = evaluator.evaluate(tokens, { ...context, allowForwardRef: false });
			if (value === null) throw new Error(`${description} its default must be known where the struct is defined.`);
			if (kind === "bytes") {
				if (typeof value === "number") {
					assertFitsInBytes(value, 1, description);
					return { fill: value & 0xff };
				}
				return { bytes: fieldByteSequence(evaluator, value, size, description, at, context) };
			}
			if (value instanceof RelocValue) {
				checkRelocatableElement(value, size, description, at);
				if (value.byteShift === undefined) assertFitsInBytes(value.offset, size, description);
				return { value, at };
			}
			const number = evaluator.asNumber(value, context, at) as number;
			assertFitsInBytes(number, size, description);
			return { value: number, at };
		} catch (e) {
			throw e instanceof AsmError || !(e instanceof Error) ? e : AsmError.at(e.message, at);
		}
	}

	/** The size or layout of a field must be known where the containing struct is defined. */
	private readReservation(written: string, directive: Token, operand: Token[], context: DirectiveContext): number | StructLayout {
		if (operand.length === 0) throw AsmError.at(`${written} in a struct needs a count of bytes.`, directive);
		const value = this.assembler.expressionEvaluator.evaluate(operand, { ...context, allowForwardRef: false, allowStructArray: true });
		if (value instanceof StructType || value instanceof StructArrayType) return value;
		if (typeof value !== "number" || !Number.isInteger(value) || value < 0)
			throw AsmError.at(`${written} count: ${value} isn't a whole number of bytes (0 or more).`, operand[0] as Token);
		return value;
	}
}

/**
 * A value typed by a struct, `$0300 as Sprite` (`=`, `.equ`, `.let`): the value's tokens and the struct, which must be
 * defined before. Without `as`, the tokens as they are and no struct. `next`, the token after them, can't be a `{` on their line:
 * an instance at an address has no bytes for its fields' values.
 */
export function readStructType(
	tokens: Token[],
	evaluator: ExpressionEvaluator,
	context: EvaluationContext,
	next: Token | null,
): { valueTokens: Token[]; struct?: StructLayout } {
	let depth = 0;
	const asIndex = tokens.findIndex((token, index) => {
		const next = tokens[index + 1];
		if (depth === 0 && token.type === "IDENTIFIER" && token.value === "AS" && next?.type === "IDENTIFIER") return true;
		depth += nestingDelta(token);
		return false;
	});
	if (asIndex === -1) return { valueTokens: tokens };

	const as = tokens[asIndex] as Token;
	const typeTokens = tokens.slice(asIndex + 1);
	const typeToken = typeTokens[0] as Token;
	const bracket = typeTokens[1];
	const last = typeTokens.at(-1);
	if (bracket && (bracket.type !== "OPERATOR" || bracket.value !== "[" || last?.type !== "OPERATOR" || last.value !== "]"))
		throw AsmError.at(`Unexpected '${tokenText(bracket)}' after the struct type.`, bracket);
	const valueTokens = tokens.slice(0, asIndex);
	if (valueTokens.length === 0) throw AsmError.at(`Missing the address before '${tokenText(as)}'.`, as);
	const struct = evaluator.evaluate(typeTokens, { ...context, allowForwardRef: false, allowStructArray: true });
	if (!(struct instanceof StructType || struct instanceof StructArrayType)) throw AsmError.at(`'${tokenText(typeToken)}' is not a struct.`, typeToken);
	if (next?.type === "LBRACE" && next.line === typeToken.line) {
		const name = StructType.nameOf(struct instanceof StructArrayType ? struct.element : struct);
		throw AsmError.at(`An instance made with 'as' has no bytes: its fields take no values. .res ${name} { … } reserves them, with their values.`, next);
	}
	return { valueTokens, struct };
}

/** Checks that `value`, an instance of `struct`, is an address: a number, or relocatable. Not known yet in pass 1 (null) is fine. */
export function checkInstance(value: SymbolValue | null, struct: StructLayout, at: Token) {
	if (value === null || typeof value === "number" || (value instanceof RelocValue && value.byteShift === undefined)) return;
	const shown = value instanceof RelocValue ? `${value}` : JSON.stringify(value);
	throw AsmError.at(
		`An instance of ${StructType.nameOf(struct instanceof StructArrayType ? struct.element : struct)} is an address: ${shown} isn't one.`,
		at,
	);
}
