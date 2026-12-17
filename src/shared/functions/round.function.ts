import { AsmError } from "../../utils/error.utils";
import { charCode } from "../../utils/number.utils";
import type { Token } from "../lexer/lexer.class";
import type { EvaluationStack, FunctionHandler } from "./types";

export const roundFunction: FunctionHandler = (
	stack: EvaluationStack,
	token: Token,
	_symbolTable,
	_argCount,
	_resolver,
	_allowForwardRef,
	_call,
	convertCharacter = charCode,
): void => {
	const arg = convertCharacter(stack.pop());

	if (typeof arg !== "number") throw AsmError.at(".ROUND() requires a number argument.", token);

	stack.push(Math.round(arg));
};
