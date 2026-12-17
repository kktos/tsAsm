import { AsmError } from "../../utils/error.utils";
import { charCode } from "../../utils/number.utils";
import type { IFunctionDef } from "./types";

export function extremaFunction(name: "MIN" | "MAX", compare: (left: number, right: number) => number): IFunctionDef {
	return {
		minArgs: 1,
		maxArgs: Number.POSITIVE_INFINITY,
		collectionArgument: true,
		parameters: ["value"],
		description: `The ${name === "MIN" ? "smallest" : "largest"} of one or more numbers, or of the values in a single array or enum.`,
		handler(stack, token, _symbolTable, argCount = 0, _resolver, _allowForwardRef, _call, convertCharacter = charCode) {
			if (argCount === 0) throw AsmError.at(`.${name}() requires a non-empty array or enum.`, token);

			const start = stack.length - argCount;
			let result = name === "MIN" ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
			for (let index = start; index < stack.length; index++) {
				const value = convertCharacter(stack[index]);
				if (typeof value !== "number") throw AsmError.at(`.${name}() requires numeric values.`, token);
				result = compare(result, value);
			}
			stack.length = start;
			stack.push(result);
		},
	};
}
