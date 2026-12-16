import type { Parser } from "../assembler/parser.class";
import type { ScalarToken, Token } from "../shared/lexer/lexer.class";
import { AsmError } from "../utils/error.utils";
import { nestingDelta, tokensByLine } from "../utils/token.utils";
import type { DirectiveContext, DirectiveRuntime, IDirective } from "./directive.interface";

export class EnumDirective implements IDirective {
	public isBlockDirective = true;
	public isRawDirective = true;

	constructor(private readonly runtime: DirectiveRuntime) {}

	/** Collect this block with its delimiters so an enclosing block can replay it in either form. */
	public getRawBlock(parser: Parser, directive: Token): Token[] {
		const start = parser.getPosition();
		parser.getInstructionTokens(directive);
		parser.getDirectiveBlockTokens("ENUM");
		return Array.from({ length: parser.getPosition() - start }, (_, offset) => parser.ensureToken(start + offset) as Token);
	}

	public handlePassOne(directive: ScalarToken, context: DirectiveContext): void {
		this.define(directive, context);
	}

	public handlePassTwo(directive: ScalarToken, context: DirectiveContext): void {
		this.define(directive, context);
	}

	private define(directive: ScalarToken, context: DirectiveContext) {
		const { parser, symbolTable, lister } = this.runtime;
		const [name, extra] = parser.getInstructionTokens(directive);
		if (name?.type !== "IDENTIFIER") throw AsmError.at(".ENUM needs a name.", name ?? directive);
		if (name.value.includes("::")) throw AsmError.at("An enum name must be unqualified.", name);
		if (extra) throw AsmError.at("Expected an enum block after its name.", extra);
		if (name.value === "GLOBAL") throw AsmError.at("GLOBAL is reserved for the global namespace.", name);
		const body = parser.getDirectiveBlockTokens(directive.value);
		lister.directive(directive, name.raw ?? name.value);
		symbolTable.withEnum(name.value, { filename: context.filename, line: name.line, column: name.column }, () => {
			let next = 0;
			for (const [member, equals, ...expression] of enumMembers(body)) {
				if (member?.type !== "IDENTIFIER") throw AsmError.at("Expected an enum member name.", member ?? directive);
				if (member.value.includes("::")) throw AsmError.at("An enum member name must be unqualified.", member);
				if (equals && (equals.type !== "OPERATOR" || equals.value !== "=")) throw AsmError.at("Expected '=' after the enum member name.", equals);
				if (equals && !expression.length) throw AsmError.at("Missing expression.", equals);
				const value = equals ? this.runtime.evaluator.evaluate(expression, { ...context, allowForwardRef: false }) : next;
				if (typeof value !== "number" || !Number.isSafeInteger(value))
					throw AsmError.at("An enum value must be a safe integer.", expression[0] ?? member);
				symbolTable.defineConstant(member.value, value, { filename: context.filename, line: member.line, column: member.column }, { computed: true });
				lister.symbol(member.raw ?? member.value, value);
				next = value + 1;
			}
		});
	}
}

/** A member ends at a line break or a comma outside parentheses and brackets. */
function* enumMembers(body: Token[]): Generator<Token[]> {
	for (const line of tokensByLine(body)) {
		let start = 0;
		let depth = 0;
		for (const [index, token] of line.entries()) {
			if (token.type === "COMMA" && depth <= 0) {
				if (index === start) throw AsmError.at("Expected an enum member name.", token);
				yield line.slice(start, index);
				start = index + 1;
			}
			depth += nestingDelta(token);
		}
		if (start < line.length) yield line.slice(start);
	}
}
