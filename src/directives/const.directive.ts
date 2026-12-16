import type { Assembler } from "../assembler/polyasm";
import type { ILister } from "../helpers/lister.class";
import { readNamedAssignment } from "../helpers/named-assignment";
import type { ScalarToken } from "../shared/lexer/lexer.class";
import type { DirectiveContext, IDirective } from "./directive.interface";

export class ConstDirective implements IDirective {
	public isBlockDirective = false;
	public isRawDirective = false;

	constructor(
		private readonly assembler: Assembler,
		private readonly lister: ILister,
	) {}

	public handlePassOne(directive: ScalarToken, context: DirectiveContext): void {
		this.defineConstant(directive, context);
	}

	public handlePassTwo(directive: ScalarToken, context: DirectiveContext): void {
		this.defineConstant(directive, context);
	}

	private defineConstant(directive: ScalarToken, context: DirectiveContext) {
		const { name, value, struct, isLocal, source } = readNamedAssignment(this.assembler, directive, context);
		this.lister.symbol(name, value);
		const symbol = this.assembler.symbolTable.defineConstant(name, value, source, {
			nonVolatile: !isLocal,
			computed: true,
		});
		if (struct) symbol.struct = struct;
	}
}
