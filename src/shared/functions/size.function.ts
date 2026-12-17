import { StructArrayType, StructType } from "../../assembler/struct-type.class";
import type { PASymbolTable } from "../../assembler/symbol.class";
import { AsmError } from "../../utils/error.utils";
import type { Token } from "../lexer/lexer.class";
import type { EvaluationStack } from "./types";

/**
 * Gives the byte size of a struct or instance, or the member count of an enum.
 * The name is written as is, or given as a string.
 * In pass 1, a symbol defined later isn't known yet: null.
 */
export function sizeFunction(
	stack: EvaluationStack,
	token: Token,
	symbolTable: PASymbolTable,
	_argCount?: number,
	_resolver?: unknown,
	allowForwardRef?: boolean,
) {
	const arg = stack.pop();
	if (arg instanceof StructType || arg instanceof StructArrayType) {
		stack.push(StructType.sizeOf(arg));
		return;
	}
	if (typeof arg !== "string") throw AsmError.at(".SIZE() takes a struct, a struct instance, or an enum name.", token);

	const value = symbolTable.lookupSymbol(arg);
	if (value instanceof StructType) {
		stack.push(StructType.sizeOf(value));
		return;
	}
	const struct = symbolTable.structOf(arg);
	if (struct) {
		stack.push(StructType.sizeOf(struct));
		return;
	}
	const enumSize = symbolTable.enumSize(arg);
	if (enumSize !== undefined) {
		stack.push(enumSize);
		return;
	}
	if (value === undefined && allowForwardRef) {
		stack.push(null);
		return;
	}
	if (value === undefined) throw AsmError.at(`Undefined symbol '${arg}'.`, token);
	throw AsmError.at(`.SIZE() takes a struct, a struct instance, or an enum name. '${arg}' does not name one.`, token);
}
