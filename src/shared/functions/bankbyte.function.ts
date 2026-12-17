import { RelocValue, relocatableByte } from "../../assembler/reloc-value.class";
import { AsmError } from "../../utils/error.utils";
import { charCode } from "../../utils/number.utils";
import type { Token } from "../lexer/lexer.class";
import type { EvaluationStack, FunctionHandler } from "./types";

export const bankbyteFunction: FunctionHandler = (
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

	// this is probably a label not yet resolved (pass 1)
	if (arg === null) {
		stack.push(null);
		return;
	}

	if (arg instanceof RelocValue) {
		stack.push(relocatableByte(arg, 16, `.${String(token.value).toUpperCase()}()`, token));
		return;
	}

	if (typeof arg !== "number") throw AsmError.at(`.${String(token.value).toUpperCase()}() requires a number argument.`, token);

	stack.push((arg >> 16) & 0xff);
};
