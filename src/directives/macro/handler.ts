import type { LocalOptions } from "../../assembler/options";
import type { Parser } from "../../assembler/parser.class";
import type { PASymbolTable } from "../../assembler/symbol.class";
import type { ILister } from "../../helpers/lister.class";
import type { NameLookupScope, ScalarToken, Token } from "../../shared/lexer/lexer.class";
import { AsmError } from "../../utils/error.utils";
import { nestingDelta } from "../../utils/token.utils";
import type { MacroDefinition } from "./macro.interface";
import { isTextArg, markAsText } from "./text-arg";

const DEFAULT_MAX_MACRO_DEPTH = 32;

export class MacroHandler {
	public macroDefinitions = new Map<string, MacroDefinition>();
	/** The macros whose `.macro` this pass has reached: see `isDefined`. */
	private reached = new Set<string>();
	/** Expansions done in this pass: numbers each call's scope, the same in both passes (a loop calls from the same line). */
	private expansionCount = 0;

	constructor(
		private readonly parser: Parser,
		private readonly symbolTable: PASymbolTable,
		private readonly lister: ILister,
		/** Maximum number of nested macro expansions. */
		private readonly maxDepth = DEFAULT_MAX_MACRO_DEPTH,
		/** Replaces macro parameters in tokens by their arguments. Needed to forward parameters to a nested macro call. */
		private readonly substituteArgs?: (tokens: Token[], macroArgs: Map<string, Token[]>) => Token[],
		/** Sets the local options for a macro body, until the function it returns. None in a link script, without `.option`. */
		private readonly useLocalOptions?: (options: LocalOptions) => () => void,
		/** Sets the local-label anchor for a namespaced macro and returns a function to restore the caller's anchor. */
		private readonly useLabel?: (label: string | null) => () => void,
	) {}

	/** At the start of a pass: the expansions are numbered from 0 again, so pass 2 finds pass 1's scopes. */
	public rewind() {
		this.expansionCount = 0;
		this.reached.clear();
	}

	public isMacro(name: string): boolean {
		return this.lookupMacro(name) !== undefined;
	}

	/** Bare names prefer the current namespace's opt-in macros once their declarations are reached. */
	public lookupMacro(name: string): MacroDefinition | undefined {
		return this.resolveMacro(name, false);
	}

	private resolveMacro(name: string, reachedOnly: boolean): MacroDefinition | undefined {
		if (!name.includes("::")) {
			const namespace = this.symbolTable.getActiveNamedNamespace();
			if (namespace) {
				const qualified = `${namespace}::${name}`;
				const local = this.macroDefinitions.get(qualified);
				if (local?.namespace && this.reached.has(qualified)) return local;
			}
		}
		const definition = this.macroDefinitions.get(name);
		if (definition && (!(reachedOnly || definition.namespace) || this.reached.has(name))) return definition;
	}

	/** The `.macro` of `name` was reached in this pass. */
	public markReached(name: string) {
		this.reached.add(name);
	}

	/** Whether the macro is defined at this point of the source, as `PASymbolTable.isDefined` for a symbol. */
	public isDefined(name: string): boolean {
		return this.resolveMacro(name.toUpperCase(), true) !== undefined;
	}

	/** Expands a macro by injecting its tokens into the stream with argument substitution. */
	public expandMacro(macroToken: ScalarToken, definition = this.lookupMacro(macroToken.value), currentLabel?: string | null) {
		if (!definition) throw new Error(`Macro '${macroToken.value}' not defined.`);
		const macroName = definition.name;

		// Stop runaway recursion before it exhausts memory.
		const activeExpansions = this.parser.tokenStreamStack.filter((stream) => stream.macroName).length;
		if (activeExpansions >= this.maxDepth)
			throw AsmError.at(`Macro '${macroName}' nested more than ${this.maxDepth} levels deep. Is it recursive without an end condition?`, macroToken);

		let passedArgsArray = this.parseMacroArguments(macroToken);

		// Called from inside another macro: the arguments can use that macro's parameters.
		// Replace them now, as arguments are evaluated without any macro parameters in scope.
		const callerArgs = this.parser.tokenStreamStack.at(-1)?.macroArgs;
		const substituteArgs = this.substituteArgs;
		if (callerArgs && substituteArgs) passedArgsArray = passedArgsArray.map((argTokens) => substituteArgs(argTokens, callerArgs));

		if (definition.definitionScope) {
			const argumentScope: NameLookupScope = { scopes: this.symbolTable.captureScopes(), currentLabel };
			passedArgsArray = passedArgsArray.map((tokens) => {
				// Forwarded tokens keep the scope of the expression they came from.
				const scoped = tokens.map((token) => (token.argumentScope ? token : { ...token, argumentScope }));
				return isTextArg(tokens) ? markAsText(scoped) : scoped;
			});
		}

		const macroArgs = new Map<string, Token[]>();

		// Argument validation and mapping
		const required = definition.defaults.filter((value) => !value).length;
		const { parameters } = definition;
		if (passedArgsArray.length < required)
			throw definition.restParameter
				? AsmError.at(`Not enough arguments for macro '${macroName}'. Expected at least ${required}, but got ${passedArgsArray.length}.`, macroToken)
				: new Error(`Macro '${macroName}' expects ${this.expected(required, parameters.length)}, but got ${passedArgsArray.length}.`);
		if (!definition.restParameter && passedArgsArray.length > parameters.length)
			throw new Error(`Macro '${macroName}' expects ${this.expected(required, parameters.length)}, but got ${passedArgsArray.length}.`);

		// An omitted argument is its default, as if written at the call: it can use the parameters before it.
		const defaulted: Token[][] = [];
		parameters.forEach((param, index) => {
			const argTokens = passedArgsArray[index] ?? this.defaultArgument(definition, index, macroArgs, macroToken);
			if (index >= passedArgsArray.length) defaulted.push(argTokens);
			macroArgs.set(param.toUpperCase(), argTokens);
		});

		if (definition.restParameter) {
			const arrayToken: Token = {
				type: "ARRAY",
				line: macroToken.line,
				column: macroToken.column,
				value: passedArgsArray.slice(parameters.length),
			};
			macroArgs.set(definition.restParameter, [arrayToken]);
		}

		[...passedArgsArray, ...defaulted].forEach((argTokens) => this.checkValueArgument(macroName, argTokens));

		// Create a clean copy of the body tokens with updated line numbers.
		const copyBodyToken = (token: Token): Token => {
			const line = `${macroToken.line}.${token.line}`;
			if (token.type !== "INTERPOLATED_STRING") return { ...token, line };
			const parts = token.parts.map((part) => (typeof part === "string" ? part : part.map(copyBodyToken)));
			return { ...token, line, parts };
		};
		const newTokens = definition.body.map(copyBodyToken);

		this.lister.macro(macroToken.raw as string, passedArgsArray);

		const { definitionScope } = definition;
		const restoreScopes = definitionScope && this.symbolTable.useScopes(definitionScope.scopes);
		const restoreLabel = definitionScope && this.useLabel?.(definitionScope.currentLabel ?? null);
		// Pass 2 gets back the symbols pass 1 defined in this call: its body can use them before defining them.
		const scopeName = `@@macro_${macroName}_${macroToken.line}#${this.expansionCount++}__`;
		this.symbolTable.restoreAndPushScope(scopeName, `macro ${macroToken.raw ?? macroName}`);
		const restoreOptions = this.useLocalOptions?.(definition.options);

		this.parser.pushTokenStream({
			newTokens,
			macroArgs,
			macroName,
			macroCall: macroToken,
			onEndOfStream: () => {
				this.symbolTable.popScope({ wannaSave: true });
				restoreScopes?.();
				restoreLabel?.();
				restoreOptions?.();
			},
		});
	}

	/** `1`, `1 to 3` or `3`, with the unit: how many arguments a macro takes. */
	private expected(required: number, total: number): string {
		const count = required === total ? `${total}` : `${required} to ${total}`;
		return `${count} argument${total === 1 ? "" : "s"}`;
	}

	/**
	 * The argument an omitted parameter gets: its default's tokens, located at the call. The parameters before it are replaced
	 * by their arguments, as in a nested call, but its other symbols are the macro's, not the caller's.
	 */
	private defaultArgument(definition: MacroDefinition, index: number, macroArgs: Map<string, Token[]>, macroToken: ScalarToken): Token[] {
		const { line, column } = macroToken;
		const tokens = (definition.defaults[index] as Token[]).map((token) => ({ ...token, line, column }));
		return this.substituteArgs ? this.substituteArgs(tokens, macroArgs) : tokens;
	}

	/**
	 * Parses the call's arguments into a list of token arrays, one for each argument.
	 * An empty argument is an error (`m 1,,3`, `m 1,`): empty text is written `{}`.
	 * A comma inside `( )` or `[ ]` belongs to the argument: `m .iif(c, 1, 2), [3, 4][0]` has two.
	 * An argument in `{ }` is text, pasted as is: `m {($12,x)}`. The others are expressions: `m <addr, >addr`.
	 * The `m(1, 2)` form needs its `(` glued to the name: `m (1+2)*3` has one argument.
	 */
	private parseMacroArguments(macroToken: ScalarToken): Token[][] {
		const argsArray: Token[][] = [];
		let currentArgTokens: Token[] = [];

		const firstPeek = this.parser.peek();
		if (!firstPeek || firstPeek.type === "EOF") return [];
		const hasParens =
			firstPeek.type === "OPERATOR" &&
			firstPeek.value === "(" &&
			firstPeek.line === macroToken.line &&
			firstPeek.column === macroToken.column + macroToken.value.length;

		// Without parentheses, the arguments end with the call's line, or at the '}' of a block on it, as an instruction's operand: `{ m 1, 2 }`.
		const isEnd = (token: Token | null): token is null =>
			!token || token.type === "EOF" || (!hasParens && (token.line !== macroToken.line || token.type === "RBRACE"));

		// The commas separating the arguments are at this depth: inside the call's ( ), or outside any.
		const argDepth = hasParens ? 1 : 0;
		if (hasParens) this.parser.advance(1); // consume opening '('
		let depth = argDepth;
		let lastComma: Token | undefined;

		// An argument next to a comma can't be empty. Without any comma, an empty argument list is a call without arguments.
		const pushArgument = () => {
			if (lastComma && currentArgTokens.length === 0 && !isTextArg(currentArgTokens))
				throw AsmError.at(
					`Macro '${macroToken.value}': argument ${argsArray.length + 1} is empty. An argument is a value; pass empty text as {}.`,
					lastComma,
				);
			argsArray.push(currentArgTokens);
		};

		while (true) {
			const token = this.parser.peek();
			if (isEnd(token)) break;
			this.parser.advance(1);

			if (token.type === "COMMA" && depth === argDepth) {
				lastComma = token;
				pushArgument();
				currentArgTokens = [];
				continue;
			}

			// '{' starts a text argument as its first token: '<' and '>' are low and high byte, as in any expression.
			if (depth === argDepth && currentArgTokens.length === 0 && token.type === "LBRACE") {
				currentArgTokens = markAsText(this.readTextArgument(hasParens ? undefined : macroToken.line));
				const next = this.parser.peek();
				const endsHere = isEnd(next) || next.type === "COMMA" || (hasParens && next.type === "OPERATOR" && next.value === ")");
				if (!endsHere) throw AsmError.at(`Unexpected '${next.value}' after '}': a macro argument in { } ends at its '}'.`, next);
				continue;
			}

			depth += nestingDelta(token);
			if (hasParens && depth === 0) {
				pushArgument();
				return this.withoutEmptyCall(argsArray); // finished argument list
			}

			currentArgTokens.push(token);
		}

		if (lastComma || currentArgTokens.length > 0 || isTextArg(currentArgTokens)) pushArgument();
		return this.withoutEmptyCall(argsArray);
	}

	/** The tokens up to the `}` matching an already consumed `{`. Without parentheses, they must be on the call's `line`. */
	private readTextArgument(line?: string | number): Token[] {
		const tokens: Token[] = [];
		let braceDepth = 1;
		while (true) {
			const token = this.parser.peek();
			if (!token || token.type === "EOF" || (line !== undefined && token.line !== line)) throw new Error("Unmatched '{' in macro arguments.");
			this.parser.advance(1);
			if (token.type === "LBRACE") braceDepth++;
			if (token.type === "RBRACE" && --braceDepth === 0) return tokens;
			tokens.push(token);
		}
	}

	/**
	 * An argument not in { } is a value: an expression. An addressing mode isn't one, it's passed as text:
	 * `#` isn't an operator, and a comma in ( ) only separates a function's arguments: `m ($12,x)` needs `m {($12,x)}`.
	 */
	private checkValueArgument(macroName: string, argTokens: Token[]) {
		if (isTextArg(argTokens)) return;

		// For each open ( or [: can it hold commas (an array, a function's arguments)?
		const openings: boolean[] = [];
		const isAddressingMode = argTokens.some((token, index) => {
			if (token.type === "COMMA") return openings.at(-1) === false;
			if (token.type !== "OPERATOR") return false;
			if (token.value === "#") return true;
			if (token.value === "[") openings.push(true);
			if (token.value === "(") openings.push(argTokens[index - 1]?.type === "IDENTIFIER");
			if (token.value === ")" || token.value === "]") openings.pop();
			return false;
		});
		if (!isAddressingMode) return;

		const toText = (tokens: Token[]) => tokens.map((token) => token.raw ?? token.value).join("");
		const text = toText(argTokens);
		// `<#$4f>`: text in the old < > form, which is now { }.
		const isOperator = (token: Token | undefined, value: string) => token?.type === "OPERATOR" && token.value === value;
		const isOldText = isOperator(argTokens.at(0), "<") && isOperator(argTokens.at(-1), ">");
		const hint = isOldText ? `{${toText(argTokens.slice(1, -1))}}. Text in < > is now in { }.` : `{${text}}.`;
		throw AsmError.at(`Macro '${macroName}': '${text}' is an addressing mode, not an expression. Pass it as text, in { }: ${hint}`, argTokens[0] as Token);
	}

	private withoutEmptyCall(argsArray: Token[][]): Token[][] {
		// If the original tokens were empty, or if the only argument found is empty,
		// it means there were no actual arguments. An empty `{}` is one.
		const [first] = argsArray;
		if (argsArray.length === 1 && first?.length === 0 && !isTextArg(first)) return [];

		return argsArray;
	}
}
