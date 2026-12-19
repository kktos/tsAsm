import { RelocValue } from "../../assembler/reloc-value.class";
import type { Segment } from "../../linker/linker.class";
import { AsmError } from "../../utils/error.utils";
import type { IFunctionDef } from "./types";

/**
 * `.sizeof(CODE)`: the size of a segment, once every source is assembled. A value that is only known then: written as
 * is, the linker patches it in. Taken `+ n`, `- n`, `<`, `>` or `^`, it can be written in data (`.dw .sizeof(CODE)`)
 * and as an immediate (`lda #<.sizeof(CODE)`). The name is written as is, or given as a string.
 * In pass 1, a segment defined further down isn't known yet: `null`.
 */
export function sizeofFunction(findSegment: (name: string) => Segment | undefined): IFunctionDef {
	return {
		handler: (stack, token, _symbolTable, _argCount, _resolver, allowForwardRef) => {
			const name = stack.pop();
			if (typeof name !== "string") throw AsmError.at(`.SIZEOF() needs a segment name: .sizeof(CODE) or .sizeof("CODE").`, token);
			if (findSegment(name)) stack.push(new RelocValue(name, 0, undefined, "size"));
			else if (allowForwardRef) stack.push(null);
			else throw AsmError.at(`Segment '${name}' not found.`, token);
		},
		minArgs: 1,
		maxArgs: 1,
		nameArgs: 1,
		parameters: ["segment"],
		description: "The size of a segment, known once every source is assembled: `.dw .sizeof(CODE)`. It takes + n, - n, <, > and ^.",
	};
}
