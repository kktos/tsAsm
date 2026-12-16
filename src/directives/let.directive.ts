import type { Assembler } from "../assembler/polyasm";
import type { ILister } from "../helpers/lister.class";
import { readNamedAssignment } from "../helpers/named-assignment";
import type { ScalarToken } from "../shared/lexer/lexer.class";
import type { DirectiveContext, IDirective } from "./directive.interface";

export class LetDirective implements IDirective {
	public isBlockDirective = false;
	public isRawDirective = false;

	constructor(
		private readonly assembler: Assembler,
		private readonly lister: ILister,
	) {}

	public handlePassOne(directive: ScalarToken, context: DirectiveContext): void {
		this.handleAssignment(directive, context);
	}

	public handlePassTwo(directive: ScalarToken, context: DirectiveContext): void {
		this.handleAssignment(directive, context);
	}

	private handleAssignment(directive: ScalarToken, context: DirectiveContext) {
		const { name, value, struct, isLocal, source, identifier } = readNamedAssignment(this.assembler, directive, context);
		this.lister.symbol(name, value);
		const symbolTable = this.assembler.symbolTable;
		if (this.assembler.pass === 1 || (isLocal && !symbolTable.hasSymbolInScope(name))) symbolTable.defineVariable(name, value, source, !isLocal);
		else symbolTable.updateSymbol(name, value, !isLocal);
		symbolTable.setStruct(name, struct);
		if (identifier) this.assembler.reportAssignment(identifier, name);
	}
}
