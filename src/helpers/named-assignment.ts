import type { Assembler } from "../assembler/polyasm";
import type { SymbolValue } from "../assembler/symbol.class";
import type { DirectiveContext } from "../directives/directive.interface";
import { checkInstance, readStructType } from "../directives/struct.directive";
import type { ScalarToken, Token } from "../shared/lexer/lexer.class";
import { hasNoMoreThanOne } from "../utils/array.utils";

export function readNamedAssignment(assembler: Assembler, directive: ScalarToken, context: DirectiveContext) {
	const parser = assembler.parser;
	const lineTokens = parser.getExpressionTokens(directive);
	// The expression ends before `as`, an identifier after its value: `.let p = $80 as Sprite`.
	const as = parser.peek();
	if (as?.type === "IDENTIFIER" && as.value === "AS" && as.line === directive.line) lineTokens.push(...parser.getInstructionTokens(directive));
	if (!hasNoMoreThanOne<Token>(lineTokens, (token: Token) => token.type === "OPERATOR" && token.value === "="))
		throw new Error(`.${directive.value} expression only allows operator "==" to test equality.`);

	const index = lineTokens.findIndex((token) => token.type === "OPERATOR" && token.value === "=");
	if (index < 0) throw new Error(`.${directive.value} needs '=' between the name and value.`);

	let name: SymbolValue = "";
	const nameTokens = lineTokens.slice(0, index);
	if (nameTokens.length === 1 && nameTokens[0]?.type === "IDENTIFIER") name = nameTokens[0].value;
	else name = assembler.expressionEvaluator.evaluate(nameTokens, context);
	if (typeof name !== "string") throw new Error("Expected a string for symbol name.");

	if (!parser.lexer.isValidIdentifier(name)) throw new Error(`Invalid identifier for symbol name: ${name}.`);

	const { valueTokens, struct } = readStructType(lineTokens.slice(index + 1), assembler.expressionEvaluator, context, parser.peek());
	const value = assembler.expressionEvaluator.evaluate(valueTokens, context);
	if (struct) checkInstance(value, struct, valueTokens[0] as Token);

	const nameToken = nameTokens[0] ?? directive;
	// A macro exports to its enclosing scope, while a function keeps its own symbols.
	const isLocal = assembler.symbolTable.isFunctionScope();
	const identifier = nameTokens.length === 1 && nameToken.type === "IDENTIFIER" ? nameToken : undefined;
	const source = { filename: context.filename, line: nameToken.line, column: nameToken.column, nameIsComputed: identifier === undefined };
	return { name, value, struct, isLocal, source, identifier };
}
