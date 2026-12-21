import type { Segment } from "../linker/linker.class";
import type { ScalarToken, Token } from "../shared/lexer/lexer.class";
import type { SymbolValue } from "./symbol.class";
import type { UserFunction } from "./user-function.class";

export const PRECEDENCE: Record<string, number> = {
	// Property access has the highest precedence
	PROPERTY_ACCESS: 10,

	// Unary operators (highest precedence)
	UNARY_MINUS: 9,
	"!": 9,
	UNARY_MSB: 9,
	UNARY_LSB: 9,
	UNARY_BANK: 9,

	// High precedence for array indexing
	ARRAY_ACCESS: 9,

	// Binary operators follow ca65's precedence (https://cc65.github.io/doc/ca65.html#ss5.5).
	// Unlike ca65, `!` stays a high-precedence unary operator (above).

	// Multiplicative, bitwise AND / XOR, shifts
	"*": 8,
	"/": 8,
	"%": 8,
	"&": 8,
	"^": 8,
	"<<": 8,
	">>": 8,

	// Additive, bitwise OR
	"+": 7,
	"-": 7,
	"|": 7,

	// Comparisons
	"<": 6,
	">": 6,
	"<=": 6,
	">=": 6,
	"=": 6,
	"==": 6,
	"!=": 6,

	// Logical AND
	"&&": 5,

	// Logical OR (lowest precedence)
	"||": 4,
};

export type ValueHolder = { value: number };
/**
 * Provides the context needed for the expression evaluator to resolve symbols
 * and the current program counter.
 */

export interface EvaluationContext {
	PC: ValueHolder;
	macroArgs?: Map<string, Token[]>;
	allowForwardRef?: boolean;
	/** In a reservation count, a subscript on a struct type declares an array layout. */
	allowStructArray?: boolean;
	currentLabel?: string | null;
}

/** What the evaluator asks of the assembler or the linker it evaluates for. */
export interface EvaluatorHost {
	/** A system variable: `.PC`, `.SEGMENT`… */
	resolveSysValue(nameToken: Token): SymbolValue | undefined;
	/** A segment by name, for `.segment(name)`. */
	findSegment(name: string): Segment | undefined;
	/** A symbol of the assembled source, for a linker script's `.symbol(name)`. Without it, `.symbol()` doesn't exist. */
	findSourceSymbol?(name: string): SymbolValue | undefined;
	/** An address in the current segment, `*` or an anonymous label: relocatable in a relocatable segment. Without it, the address. */
	addressValue?(address: number): SymbolValue;
	/** The address of the anonymous label `distance` labels away, in definition order. Without it, there are none. */
	findAnonymousLabel?(distance: number): number | null;
	/** Whether a macro is defined at this point, for `.def(name)` / `.undef(name)`. Without it, there are none. */
	isMacroDefined?(name: string): boolean;
	/**
	 * Runs the statements of a block function's body, in the call's scope, up to its `.return`: its value. Without it,
	 * a block function can't be called.
	 */
	runFunction?(fn: UserFunction): SymbolValue;
	useFunctionOptions?(fn: UserFunction): () => void;
	charmap?(): UserFunction | undefined;
	/** The `function.recursion` option: how deep a function can call itself. Without it, the option's default. */
	functionRecursion?(): number;
	/** `token` names `symbolName`, defined: for the assembler's `onSymbolReference`. */
	referenceSymbol?(token: Token, symbolName: string): void;
	/** `token` names a completed enum whose values were requested. */
	referenceEnum?(token: ScalarToken): void;
	/** `token`, an anonymous label reference, names the label `distance` labels away. */
	referenceAnonymousLabel?(token: Token, distance: number): void;
}
