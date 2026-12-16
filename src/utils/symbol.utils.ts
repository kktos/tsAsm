import type { PASymbolTable, SymbolValue } from "../assembler/symbol.class";
import type { DirectiveContext } from "../directives/directive.interface";
import type { Token } from "../shared/lexer/lexer.class";

/** The first symbol of an expression that isn't defined (yet): through a macro parameter, the argument's. */
export function findUndefinedSymbol(tokens: Token[], context: DirectiveContext, symbolTable: PASymbolTable): string | undefined {
	for (const [index, token] of tokens.entries()) {
		if (token.type === "INTERPOLATED_STRING") {
			for (const part of token.parts) {
				if (typeof part === "string") continue;
				const name = findUndefinedSymbol(part, context, symbolTable);
				if (name !== undefined) return name;
			}
		}
		// After a '.', it's a function (`.len(s)`) or a field (`cfg.size`), not a symbol.
		if (token.type !== "IDENTIFIER" || tokens[index - 1]?.type === "DOT") continue;
		const arg = token.argumentScope ? undefined : context.macroArgs?.get(token.value);
		if (arg) {
			const name = findUndefinedSymbol(arg, { ...context, macroArgs: undefined }, symbolTable);
			if (name !== undefined) return name;
		} else if (symbolTable.findSymbol(token.value) === undefined) return token.value;
	}
	return undefined;
}

/** `'NAME'` for the first undefined symbol of an expression, for messages: "… must be defined before it is used here". */
export function undefinedSymbolName(tokens: Token[], context: DirectiveContext, symbolTable: PASymbolTable): string {
	const name = findUndefinedSymbol(tokens, context, symbolTable);
	return name ? `'${name}'` : "Its symbol";
}

/** A field or an element read in an expression: a boolean (a segment's `relocatable`, `true` in JSON data) is 1 or 0, the assembler has no boolean. */
export function fieldValue(value: unknown): SymbolValue {
	return typeof value === "boolean" ? Number(value) : (value as SymbolValue);
}
