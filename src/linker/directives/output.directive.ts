import type { DirectiveContext, DirectiveRuntime, IDirective } from "../../directives/directive.interface";
import type { ScalarToken } from "../../shared/lexer/lexer.class";
import { AsmError } from "../../utils/error.utils";

export class OutputDirective implements IDirective {
	public isBlockDirective = false;
	public isRawDirective = false;

	constructor(private readonly runtime: DirectiveRuntime) {}

	public handlePassOne(_directive: ScalarToken, _context: DirectiveContext) {}

	public handlePassTwo(directive: ScalarToken, context: DirectiveContext) {
		const parser = this.runtime.parser;

		let fixedSize: number | undefined;
		let maxSize: number | undefined;
		let pad = 0;
		const token = parser.is("INTERPOLATED_STRING") ? parser.next()! : parser.string();
		const filename = this.runtime.evaluator.evaluate([token], context);
		if (typeof filename !== "string") throw AsmError.at("Output filename must evaluate to a string.", token);

		if (parser.isIdentifier("FIXED")) {
			parser.advance();
			const exprTokens = parser.getExpressionTokens(directive);
			fixedSize = this.runtime.evaluator.evaluateAsNumber(exprTokens, context);

			if (parser.isIdentifier("PAD")) {
				parser.advance();
				const exprTokens = parser.getExpressionTokens(directive);
				pad = this.runtime.evaluator.evaluateAsNumber(exprTokens, context);
			}
		} else if (parser.isIdentifier("MAX")) {
			parser.advance();
			const exprTokens = parser.getExpressionTokens(directive);
			maxSize = this.runtime.evaluator.evaluateAsNumber(exprTokens, context);
		}

		this.runtime.linker.setOutputFile(filename, fixedSize, pad, maxSize);
	}
}
