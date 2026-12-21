import type { ILister } from "../helpers/lister.class";
import type { Token } from "../shared/lexer/lexer.class";
import { AsmError, type DefinitionSite, type IncludeStack } from "../utils/error.utils";
import { getHex } from "../utils/hex.util";
import type { SymbolInfo } from "./polyasm.types";
import { RelocValue } from "./reloc-value.class";
import type { StructLayout } from "./struct-type.class";
import { UserFunction } from "./user-function.class";

// Internal unique key for the global namespace to avoid collisions with user namespaces
const INTERNAL_GLOBAL = "%%GLOBAL";
/** A `.proc`'s scope is this prefix and the proc's full path: `@@proc_global::CLEAR`. */
const PROC_SCOPE_PREFIX = "@@proc_";
/** A function call's scope is this prefix and the call's number: `@@function_3__`. */
const FUNCTION_SCOPE_PREFIX = "@@function_";

export type SymbolValue = number | string | object | Token[] | SymbolValue[];

type SymbolSource = {
	filename: string;
	line: number | string;
	column: number;
	nameIsComputed?: boolean;
};
interface PASymbol {
	name: string;
	value: SymbolValue;
	isConstant: boolean;
	/** A label: a constant, the address where it's defined. */
	isLabel: boolean;
	namespace: string;
	source: string;
	/** None for a constant given to the assembler, defined in the project file or on the command line: see `definePresetConstant`. */
	line?: number | string;
	column?: number;
	nameIsComputed?: boolean;
	/** The `.include` directives its file was reached through. */
	includeStack: IncludeStack;
	/** The pass that last defined it, 0 outside the passes: see `isDefined`. */
	definedInPass: number;
	/** A .const definition resolves its own value on pass two. */
	isComputedConstant?: boolean;
	/** How many values it was given before pass 2, a value set up before assembling included: see `isAmbiguousForwardReference`. */
	assignments: number;
	/** The struct it's an instance of, an address: `player.tile` is its value and the field's offset. See `setStruct`. */
	struct?: StructLayout;
}

type SymbolSite = Pick<PASymbol, "source" | "line" | "column" | "includeStack" | "nameIsComputed">;

interface NamespaceOwner {
	kind: "namespace" | "enum";
	site?: SymbolSite;
	pass: number;
	complete?: boolean;
}

function sameDefinition(left: SymbolSite, right: SymbolSite): boolean {
	return (
		left.source === right.source &&
		left.line === right.line &&
		left.column === right.column &&
		left.includeStack.length === right.includeStack.length &&
		left.includeStack.every((frame, i) => {
			const other = right.includeStack[i];
			return frame.file === other?.file && frame.line === other?.line && frame.column === other?.column && frame.macro === other?.macro;
		})
	);
}

/** An error about a symbol already defined, with a note pointing at its definition. */
function definitionError(message: string, symbol: SymbolSite, note: string, position?: SymbolSource): AsmError {
	const error = position ? AsmError.at(message, position) : new AsmError(message);
	error.notes.push({
		message: note,
		location: { file: symbol.source, line: symbol.line, column: symbol.column },
		includeStack: symbol.includeStack,
	});
	return error;
}

export class PASymbolTable {
	private symbols: Map<string, Map<string, PASymbol>> = new Map();
	private scopeStack: string[] = [];
	private savedSymbols: Map<string, Map<string, PASymbol>> = new Map();
	private namespaceMetadata: Map<string, Record<string, SymbolValue>> = new Map();
	private namespaceOwners = new Map<string, NamespaceOwner>();
	/** What messages call the scopes the user can't name (a macro call's, a function's): `macro m`, `function f`. */
	private scopeLabels: Map<string, string> = new Map();
	/** The function calls so far, naming each call's scope. */
	private functionCalls = 0;
	/** The pass being assembled, kept with each symbol defined. 0 outside the passes (symbols set up before assembling, the linker). */
	public pass = 0;

	constructor(
		private readonly lister: ILister,
		/** Where a symbol defined at `source` is, kept with it: in a macro body, its line in the macro's file. */
		private readonly definitionSite: (source: SymbolSource) => DefinitionSite = ({ filename, line, column }) => ({
			location: { file: filename, line, column },
			includeStack: [],
		}),
	) {
		this.reset();
	}

	/** Forgets every symbol, namespace and scope: back to an empty global scope. */
	reset(): void {
		this.symbols = new Map([[INTERNAL_GLOBAL, new Map()]]);
		this.scopeStack = [INTERNAL_GLOBAL];
		this.savedSymbols = new Map();
		this.namespaceMetadata = new Map();
		this.namespaceOwners.clear();
		this.scopeLabels = new Map();
	}

	/** `label` is what messages call the scope, when the user can't name it: `macro m`, `function f`. */
	restoreAndPushScope(name: string, label?: string) {
		let scope = this.savedSymbols.get(name);
		if (!scope) scope = new Map();
		this.scopeStack.push(name);
		if (!this.symbols.has(name)) this.symbols.set(name, scope);
		if (label) this.scopeLabels.set(name, label);
	}

	/** `Symbol 'X' redefined.`, with a note at its definition, or at its last one for a variable assigned more than once. */
	redefinitionError(symbol: PASymbol): AsmError {
		const { name, scope } = this.messageName(symbol);
		return definitionError(`Symbol '${name}' redefined${scope}.`, symbol, symbol.assignments > 1 ? "last assigned here" : "first defined here");
	}

	/** `Can't redefine constant 'X'.`, with a note at its definition. */
	private constantRedefinitionError(symbol: PASymbol): AsmError {
		const { name, scope } = this.messageName(symbol);
		return definitionError(`Can't redefine constant '${name}'${scope}.`, symbol, "defined here");
	}

	/**
	 * A symbol's name for messages: in its namespace, unless it's the global one, or the scope it's in when the user
	 * can't name it (`'X'` and ` in macro m`).
	 */
	private messageName(symbol: PASymbol): { name: string; scope: string } {
		const label = this.scopeLabels.get(symbol.namespace);
		if (label) return { name: symbol.name, scope: ` in ${label}` };
		return { name: symbol.namespace === INTERNAL_GLOBAL ? symbol.name : `${symbol.namespace}::${symbol.name}`, scope: "" };
	}

	/** The place a symbol keeps: where it's written, in a macro body too, and the macro calls and includes that led there. */
	private symbolSite(source: SymbolSource): SymbolSite {
		const { location, includeStack } = this.definitionSite(source);
		return {
			source: location.file ?? source.filename,
			line: location.line ?? source.line,
			column: location.column ?? source.column,
			includeStack,
			...(source.nameIsComputed ? { nameIsComputed: true } : {}),
		};
	}

	/**
	 * Stashes a symbol of the current scope, like `git stash`, so the name can be defined again for a while
	 * (a loop's iterator): the returned function pops it back, leaving the scope as it was.
	 */
	stashSymbol(symbolName: string): () => void {
		const scope = this.getCurrentScope() as Map<string, PASymbol>;
		const name = symbolName.toUpperCase();
		const saved = scope.get(name);
		scope.delete(name);
		return () => {
			if (saved) scope.set(name, saved);
			else scope.delete(name);
		};
	}

	/** The scopes in effect here, where a function defined here reads its symbols: see `withFunctionScope`. */
	captureScopes(): readonly string[] {
		return [...this.scopeStack];
	}

	/** Capture the named scopes of a macro definition, excluding individual calls and procedures. */
	captureNamespaceScopes(): readonly string[] {
		return this.scopeStack.filter((scope) => scope === INTERNAL_GLOBAL || this.namespaceOwners.get(scope)?.kind === "namespace");
	}

	/** Temporarily replace the scope stack while keeping the symbols in each scope. */
	useScopes(scopes: readonly string[]): () => void {
		const previous = this.scopeStack;
		this.scopeStack = [...scopes];
		return () => {
			this.scopeStack = previous;
		};
	}

	/**
	 * Runs `run` in a function call's scope: a new one, on top of the scopes where the function is defined instead of the
	 * caller's. Its parameters are local to the call, and its body reads the symbols of where it's defined.
	 * `label` is what messages call the scope: `function f`.
	 */
	withFunctionScope<T>(scopes: readonly string[], label: string, run: () => T): T {
		const name = `${FUNCTION_SCOPE_PREFIX}${this.functionCalls++}__`;
		const restoreScopes = this.useScopes([...scopes, name]);
		this.symbols.set(name, new Map());
		this.scopeLabels.set(name, label);
		try {
			return run();
		} finally {
			this.symbols.delete(name);
			this.scopeLabels.delete(name);
			restoreScopes();
		}
	}

	/** Pops the current scope from the stack, returning to the parent scope. */
	popScope(parm?: { wannaSave: boolean }) {
		if (this.scopeStack.length > 1) {
			const oldScopeName = this.scopeStack.pop();
			if (oldScopeName) {
				if (parm?.wannaSave) this.savedSymbols.set(oldScopeName, this.symbols.get(oldScopeName) as Map<string, PASymbol>);
				this.symbols.delete(oldScopeName);
			}
		}
	}

	/** Changes the current active namespace. */
	setNamespace(name: string, metadata?: Record<string, SymbolValue>): void {
		const ns = name.toUpperCase();
		const isGlobal = !ns || ns === "GLOBAL";
		if (!isGlobal) this.claimNamespace(ns, "namespace");

		// Reset to INTERNAL_GLOBAL base, then optionally push a named namespace on top.
		this.scopeStack = [INTERNAL_GLOBAL];

		if (!this.symbols.has(INTERNAL_GLOBAL)) this.symbols.set(INTERNAL_GLOBAL, new Map());

		if (isGlobal) {
			this.lister.directive("Set namespace: global");
			if (metadata) this.addNamespaceMetadata(INTERNAL_GLOBAL, metadata);
			return;
		}

		this.pushNamedScope(ns, metadata);
	}

	/**
	 * Pushes a named namespace onto the stack without destroying existing namespaces.
	 * Named namespaces are persistent (their symbol maps are not deleted on pop).
	 */
	pushNamespace(name: string, metadata?: Record<string, SymbolValue>, source?: SymbolSource): void {
		const ns = name.toUpperCase();
		if (ns === "GLOBAL") {
			this.setNamespace("global", metadata);
			return;
		}
		this.claimNamespace(ns, "namespace", source);
		this.pushNamedScope(ns, metadata);
	}

	withEnum(name: string, source: SymbolSource, define: () => void): void {
		const ns = name.toUpperCase();
		const owner = this.claimNamespace(ns, "enum", source);
		this.pushNamedScope(ns);
		try {
			define();
			owner.complete = true;
		} finally {
			this.popNamespace();
		}
	}

	private claimNamespace(name: string, kind: NamespaceOwner["kind"], source?: SymbolSource): NamespaceOwner {
		const owner = this.namespaceOwners.get(name);
		if (owner?.kind === "namespace" && kind === "namespace") return owner;

		const site = source && this.symbolSite(source);
		// An enum may only be opened again by its original declaration in pass two.
		const replay =
			owner?.kind === "enum" && kind === "enum" && owner.pass === 1 && this.pass === 2 && owner.site && site && sameDefinition(owner.site, site);
		if (owner && !replay) {
			const message = `Can't declare ${kind} '${name}': the name belongs to an existing ${owner.kind}.`;
			if (owner.site) throw definitionError(message, owner.site, `${owner.kind} first declared here`, source);
			throw new Error(message);
		}
		const declaration = { kind, site, pass: this.pass };
		this.namespaceOwners.set(name, declaration);
		return declaration;
	}

	private pushNamedScope(ns: string, metadata?: Record<string, SymbolValue>): void {
		if (!this.symbols.has(ns)) this.symbols.set(ns, new Map());
		this.scopeStack.push(ns);

		if (metadata) {
			this.addNamespaceMetadata(ns, metadata);
		}

		this.lister.directive(`Set namespace: ${ns}`);
	}

	private rejectEnumWrite(symbolName: string, source?: SymbolSource): void {
		const separator = symbolName.indexOf("::");
		if (separator < 0) return;

		const name = symbolName.slice(0, separator).toUpperCase();
		const owner = this.namespaceOwners.get(name);
		if (owner?.kind === "enum" && owner.site) throw definitionError(`Can't write to enum '${name}'.`, owner.site, "enum declared here", source);
	}

	/**
	 * Pops the current namespace if it's not the GLOBAL namespace.
	 * Does not delete the namespace symbol map so named namespaces remain addressable.
	 */
	popNamespace(): void {
		// Don't pop GLOBAL. Also avoid popping ephemeral local/macro scopes via this call.
		const currentRaw = this.scopeStack[this.scopeStack.length - 1];
		if (currentRaw === INTERNAL_GLOBAL) return;
		// It's a local scope; do not pop it via namespace pop.
		if (currentRaw?.startsWith("@@")) return;

		// Safe to pop named namespace (do not delete its symbol map so it remains addressable)
		this.scopeStack.pop();

		this.lister.directive(`Set namespace: ${this.getCurrentNamespace()}`);
	}

	private addNamespaceMetadata(name: string, metadata: Record<string, SymbolValue>) {
		const existing = this.namespaceMetadata.get(name) || {};
		this.namespaceMetadata.set(name, { ...existing, ...metadata });
	}

	public getNamespaceMetadata(name: string) {
		const ns = name.toLowerCase() === "global" ? INTERNAL_GLOBAL : name.toUpperCase();
		return this.namespaceMetadata.get(ns);
	}

	/** Retrieves the current active namespace. */
	getCurrentNamespace(): string {
		const current = this.scopeStack[this.scopeStack.length - 1] as string;
		if (current === INTERNAL_GLOBAL) return "global";
		return current;
	}

	/** The innermost named namespace, even inside a procedure or a macro call. */
	getActiveNamedNamespace(): string | undefined {
		return this.scopeStack.findLast((scope) => this.namespaceOwners.get(scope)?.kind === "namespace");
	}

	getCurrentScope() {
		const current = this.scopeStack[this.scopeStack.length - 1] as string;
		return this.symbols.get(current);
	}

	isVolatileScope() {
		const current = this.scopeStack[this.scopeStack.length - 1] as string;
		return current.startsWith("@@");
	}

	/** Whether the current scope is a function call's: what its body assigns stays in it, hiding an outer symbol. */
	isFunctionScope() {
		const current = this.scopeStack[this.scopeStack.length - 1] as string;
		return current.startsWith(FUNCTION_SCOPE_PREFIX);
	}

	findSymbol(symbolName: string) {
		const name = symbolName.toUpperCase();

		// Handle namespaced lookup (TOTO::LABEL)
		if (name.includes("::")) {
			const [ns, symName] = name.split("::") as [string, string];
			const targetScope = ns.toLowerCase() === "global" ? this.symbols.get(INTERNAL_GLOBAL) : this.symbols.get(ns);
			const symbol = targetScope?.get(symName);
			if (targetScope && symbol) return { scope: targetScope, symbol };
			if (this.namespaceOwners.get(ns)?.kind === "enum") return undefined;
		}

		// Search from the local scopes up to the current scope.
		for (let i = this.scopeStack.length - 1; i >= 0; i--) {
			const scopeName = this.scopeStack[i] as string;
			const scope = this.symbols.get(scopeName);
			if (scope?.has(name)) return { scope: scope, symbol: scope.get(name) as PASymbol };
			if (!scopeName.startsWith("@@")) break;
		}

		return undefined;
	}

	/** How many labels `defineLabel` has defined: a label between two instructions changes it. */
	labelsDefined = 0;

	/** Defines a label: a constant, kept as a label for the symbol file. */
	defineLabel(labelName: string, value: number | RelocValue, source: SymbolSource) {
		this.labelsDefined++;
		this.defineConstant(labelName, value, source, true);
	}

	/** The scope a macro exports to, skipping macro calls but keeping procedures. */
	private assignmentScope(nonVolatile: boolean): string {
		if (nonVolatile) {
			for (let i = this.scopeStack.length - 1; i >= 0; i--) {
				const scope = this.scopeStack[i] as string;
				if (!scope.startsWith("@@") || scope.startsWith("@@proc")) return scope;
			}
		}
		return this.scopeStack[this.scopeStack.length - 1] as string;
	}

	defineConstant(
		constantName: string,
		value: SymbolValue,
		source: SymbolSource,
		isLabelOrOptions: boolean | { nonVolatile?: boolean; computed?: boolean } = false,
	): PASymbol {
		this.rejectEnumWrite(constantName, source);
		const isLabel = isLabelOrOptions === true;
		const { nonVolatile = false, computed = false } = typeof isLabelOrOptions === "boolean" ? {} : isLabelOrOptions;
		let scope: Map<string, PASymbol> | undefined;
		let name = "";
		let ns = "";

		if (constantName.includes("::")) {
			[ns, name] = constantName.split("::") as [string, string];
			scope = ns.toLowerCase() === "global" ? this.symbols.get(INTERNAL_GLOBAL) : this.symbols.get(ns);
		} else {
			ns = this.assignmentScope(nonVolatile);
			scope = this.symbols.get(ns);
			name = constantName;
		}

		if (!scope) throw new Error(computed ? `Unknown namespace '${ns}'.` : `defineConstant: PASymbol Namespace "${ns}" doesn't exist.`);

		name = name.toUpperCase();
		const existing = scope.get(name);
		const site = this.symbolSite(source);
		if (existing) {
			// A pass-two definition may resolve its own value, but cannot take over another symbol.
			if (!computed || this.pass !== 2 || !existing.isComputedConstant || existing.definedInPass !== 1 || !sameDefinition(existing, site))
				throw this.redefinitionError(existing);
		}
		const symbol: PASymbol = {
			name,
			value,
			isConstant: true,
			isLabel,
			namespace: ns,
			...site,
			definedInPass: this.pass,
			assignments: 1,
		};
		if (computed) symbol.isComputedConstant = true;
		scope.set(name, symbol);
		return symbol;
	}

	/**
	 * A constant given to the assembler, defined before the source in the global namespace: by the project file or on
	 * the command line, `file`, which has no line for it.
	 */
	definePresetConstant(constantName: string, value: SymbolValue, file: string) {
		const scope = this.symbols.get(INTERNAL_GLOBAL) as Map<string, PASymbol>;
		const name = constantName.toUpperCase();
		const existing = scope.get(name);
		if (existing) throw this.redefinitionError(existing);
		scope.set(name, {
			name,
			value,
			isConstant: true,
			isLabel: false,
			namespace: INTERNAL_GLOBAL,
			source: file,
			includeStack: [],
			definedInPass: this.pass,
			assignments: 1,
		});
	}

	defineVariable(variableName: string, value: SymbolValue, source: SymbolSource, nonVolatile = false) {
		this.rejectEnumWrite(variableName, source);
		const ns = this.assignmentScope(nonVolatile);

		const scope = this.symbols.get(ns);
		if (!scope) throw new Error(`PASymbol ${ns} doesn't exist.`);

		const name = variableName.toUpperCase();

		const symbol = scope.get(name);
		if (symbol?.isConstant) throw this.constantRedefinitionError(symbol);

		scope.set(name, {
			name,
			value,
			isConstant: false,
			isLabel: false,
			namespace: ns,
			...this.symbolSite(source),
			definedInPass: this.pass,
			assignments: this.countAssignment(symbol),
		});
	}

	assignVariable(variableName: string, value: SymbolValue) {
		this.rejectEnumWrite(variableName);
		const symbolData = this.findSymbol(variableName);

		let scope: Map<string, PASymbol> | undefined;
		let name = "";
		let symbol: PASymbol | undefined;
		let ns = "";

		if (symbolData) {
			scope = symbolData.scope;
			name = symbolData.symbol.name;
			symbol = symbolData.symbol;
			ns = symbol.namespace;
		} else {
			ns = this.scopeStack[this.scopeStack.length - 1] as string;

			scope = this.symbols.get(ns);
			if (!scope) throw new Error(`PASymbol ${this.getCurrentNamespace()} doesn't exist.`);
			name = variableName.toUpperCase();
			symbol = scope.get(name);
		}

		if (symbol?.isConstant) throw this.constantRedefinitionError(symbol);

		if (!symbol) throw new Error(`assignVariable: Unknown symbol "${ns === INTERNAL_GLOBAL ? "global" : ns}::${name}".`);

		scope.set(name, { ...symbol, value, definedInPass: this.pass, assignments: this.countAssignment(symbol) });
	}

	updateSymbol(symbolName: string, value: SymbolValue, nonVolatile = false) {
		this.rejectEnumWrite(symbolName);
		let scope: Map<string, PASymbol> | undefined;
		let name = "";
		let ns = "";

		if (symbolName.includes("::")) {
			[ns, name] = symbolName.split("::") as [string, string];
			scope = ns.toLowerCase() === "global" ? this.symbols.get(INTERNAL_GLOBAL) : this.symbols.get(ns);
		} else {
			ns = this.assignmentScope(nonVolatile);
			scope = this.symbols.get(ns);
			name = symbolName;
		}

		if (!scope) throw new Error(`updateSymbol: PASymbol Namespace "${ns}" doesn't exist.`);

		name = name.toUpperCase();
		const symbol = scope.get(name);
		if (!symbol) throw new Error(`Unknown symbol "${ns === INTERNAL_GLOBAL ? "global" : ns}::${name}".`);
		if (symbol.isComputedConstant) throw this.constantRedefinitionError(symbol);

		scope.set(name, { ...symbol, value, definedInPass: this.pass, assignments: this.countAssignment(symbol) });
	}

	/**
	 * Makes the symbol an instance of `struct`, or of none: `player: .res Sprite`, `enemy = $0300 as Sprite`. Each
	 * definition says it, so an assignment without `as` makes it of none.
	 */
	setStruct(symbolName: string, struct: StructLayout | undefined) {
		const symbol = this.lookup(symbolName);
		if (!symbol) throw new Error(`setStruct: Unknown symbol "${symbolName}".`);
		if (struct) symbol.struct = struct;
		else delete symbol.struct;
	}

	/** The struct the symbol is an instance of, if any: see `setStruct`. */
	structOf(symbolName: string): StructLayout | undefined {
		return this.lookup(symbolName)?.struct;
	}

	lookupSymbolInScope(symbolName: string) {
		let scope: Map<string, PASymbol> | undefined;

		let name = symbolName.toUpperCase();
		let ns = "";

		if (name.includes("::")) {
			[ns, name] = name.split("::") as [string, string];
			scope = ns.toLowerCase() === "global" ? this.symbols.get(INTERNAL_GLOBAL) : this.symbols.get(ns);
		} else {
			ns = this.getCurrentNamespace();
			const namespaceKey = this.scopeStack[this.scopeStack.length - 1] as string;
			scope = this.symbols.get(namespaceKey);
		}

		if (!scope) throw new Error(`PASymbol ${ns} doesn't exist.`);

		return scope.get(name);
	}

	// test is a symbol is defined in the current NS or a specific one
	hasSymbolInScope(symbolName: string) {
		// Upper case the whole name, namespace included, as lookupSymbol does.
		const name = symbolName.toUpperCase();
		if (name.includes("::")) {
			const [ns, symName] = name.split("::") as [string, string];
			const targetScope = ns.toLowerCase() === "global" ? this.symbols.get(INTERNAL_GLOBAL) : this.symbols.get(ns);
			return targetScope?.has(symName);
		}
		const currentScope = this.getCurrentScope();
		return currentScope?.has(name);
	}

	/** A new value for `symbol`: counted before pass 2 only, as pass 2 gives it the same values again. */
	private countAssignment(symbol: PASymbol | undefined): number {
		if (!symbol) return 1;
		return this.pass === 2 ? symbol.assignments : symbol.assignments + 1;
	}

	/**
	 * Whether the variable is used in pass 2 before it's assigned there, while it was given several values:
	 * it still has the last one of pass 1, not the one it has at this point of the source.
	 */
	isAmbiguousForwardReference(symbolName: string): boolean {
		const symbol = this.lookup(symbolName);
		return this.pass === 2 && symbol !== undefined && !symbol.isConstant && symbol.definedInPass !== 2 && symbol.assignments > 1;
	}

	/**
	 * The value of a symbol of the global namespace, or of `ns` for `ns::name`, whatever the current scope: what a
	 * linker script reads with `.symbol()`. A `.proc`'s or a macro's locals aren't there.
	 */
	lookupGlobalSymbol(symbolName: string): SymbolValue | undefined {
		const path = symbolName.toUpperCase().split("::");
		if (path.length > 2) return undefined;

		const [ns, name] = path.length === 2 ? (path as [string, string]) : ["GLOBAL", path[0] as string];
		const scope = this.symbols.get(ns === "GLOBAL" ? INTERNAL_GLOBAL : ns);
		return name === "*" ? undefined : scope?.get(name)?.value;
	}

	lookupSymbol(symbolName: string) {
		return this.lookup(symbolName)?.value;
	}

	enumValues(name: string): SymbolValue[] | undefined {
		const scope = this.completedEnumScope(name);
		return scope && Array.from(scope.values(), (member) => member.value);
	}

	enumSize(name: string): number | undefined {
		return this.completedEnumScope(name)?.size;
	}

	private completedEnumScope(name: string): Map<string, PASymbol> | undefined {
		const key = name.toUpperCase();
		const owner = this.namespaceOwners.get(key);
		if (owner?.kind !== "enum" || !owner.complete) return undefined;
		return this.symbols.get(key);
	}

	/**
	 * Whether the symbol is defined at this point of the source: pass 2 still has every symbol of pass 1,
	 * so one defined further down isn't, as in pass 1. Both passes take the same `.if .undef(X)` branch.
	 */
	isDefined(symbolName: string): boolean {
		const symbol = this.lookup(symbolName);
		return symbol !== undefined && (symbol.definedInPass === 0 || symbol.definedInPass === this.pass);
	}

	private lookup(symbolName: string): PASymbol | undefined {
		const name = symbolName.toUpperCase();

		// Handle namespaced lookup (TOTO::LABEL)
		if (name.includes("::")) {
			const [ns, symName] = name.split("::") as [string, string];
			const targetScope = ns.toLowerCase() === "global" ? this.symbols.get(INTERNAL_GLOBAL) : this.symbols.get(ns);
			if (this.namespaceOwners.get(ns)?.kind === "enum" || targetScope?.has(symName)) return targetScope?.get(symName);
		}

		// Search from the local scopes up to the current scope.
		for (let i = this.scopeStack.length - 1; i >= 0; i--) {
			const scopeName = this.scopeStack[i] as string;
			const scope = this.symbols.get(scopeName);
			if (scope?.has(name)) return scope.get(name);
		}

		return undefined;
	}

	/** What `symbolName` refers to here, found as its value is: see `SymbolInfo`. */
	describe(symbolName: string): SymbolInfo | undefined {
		const symbol = this.lookup(symbolName);
		return symbol && this.info(symbol);
	}

	describeEnum(name: string): SymbolInfo | undefined {
		const key = name.toUpperCase();
		const owner = this.namespaceOwners.get(key);
		if (owner?.kind !== "enum" || !owner.complete || !owner.site) return undefined;
		const { source, line, column, includeStack } = owner.site;
		return { name: key, kind: "enum", value: this.enumValues(key), site: { location: { file: source, line, column }, includeStack } };
	}

	/** Every symbol defined, a closed `.proc`'s too: those of a macro call or a function call are gone with it. */
	definitions(): SymbolInfo[] {
		const scopes = [...this.symbols.values(), ...this.savedSymbols.values()];
		const symbols = [...new Set(scopes.flatMap((scope) => [...scope.values()]))].filter((symbol) => symbol.name !== "*").map((symbol) => this.info(symbol));
		for (const name of this.namespaceOwners.keys()) {
			const enumeration = this.describeEnum(name);
			if (enumeration) symbols.push(enumeration);
		}
		return symbols;
	}

	private info(symbol: PASymbol): SymbolInfo {
		const site = { location: { file: symbol.source, line: symbol.line, column: symbol.column }, includeStack: symbol.includeStack };
		const info: SymbolInfo = { name: symbol.name, kind: "variable", site };
		if (symbol.nameIsComputed) info.nameIsComputed = true;
		const namespace = this.namespaceName(symbol.namespace);
		if (namespace) info.namespace = namespace;
		if (symbol.value instanceof UserFunction) {
			info.kind = "function";
			info.parameters = symbol.value.parameters.map((parameter) => parameter.raw ?? parameter.value);
			return info;
		}
		info.kind = symbol.isLabel ? "label" : symbol.isConstant ? "constant" : "variable";
		info.value = symbol.value;
		return info;
	}

	/** A scope's name for the user: a namespace's, `proc CLEAR`, `macro m`; none for the global scope or an internal one. */
	private namespaceName(scope: string): string | undefined {
		if (scope === INTERNAL_GLOBAL) return undefined;
		const label = this.scopeLabels.get(scope);
		if (label) return label;
		if (scope.startsWith(PROC_SCOPE_PREFIX)) return `proc ${scope.slice(PROC_SCOPE_PREFIX.length).replace(/^GLOBAL::/i, "")}`;
		return scope.startsWith("@@") || scope.startsWith("__") ? undefined : scope;
	}

	/**
	 * Gets the full path of a symbol, like "namespace::symbol".
	 * It searches for the symbol in the current scope hierarchy.
	 * @param symbolName The name of the symbol to find.
	 * @returns The full path of the symbol as a string.
	 */
	public getSymbolFullPath(symbolName: string): string {
		const name = symbolName.toUpperCase();

		// Search from the current scope up to the global scope.
		for (let i = this.scopeStack.length - 1; i >= 0; i--) {
			const scopeName = this.scopeStack[i] as string;
			const scope = this.symbols.get(scopeName);
			if (scope?.has(name)) {
				// Found the symbol. The namespace is part of the symbol definition.
				const symbol = scope.get(name);
				if (symbol) return this.fullPath(symbol);
			}
		}
		return "";
	}

	/** A symbol's name in its namespace, `global::X`, or only its name for an ephemeral/local symbol. */
	private fullPath(symbol: PASymbol): string {
		const namespace = symbol.namespace === INTERNAL_GLOBAL ? "global" : symbol.namespace;
		if (namespace.startsWith("__")) return symbol.name;
		return `${namespace}::${symbol.name}`;
	}

	/** The scope of the `.proc` named `procName`, defined in the current scope. */
	public procScopeId(procName: string): string {
		return `${PROC_SCOPE_PREFIX}${this.getSymbolFullPath(procName)}`;
	}

	/**
	 * Gathers all unique symbol names from all scopes.
	 * @returns An array of all defined symbol names.
	 */
	public getAllSymbolNames(): string[] {
		const allNames = new Set<string>();
		for (const scope of this.symbols.values()) {
			scope.forEach((_symbol, name) => {
				allNames.add(name);
			});
		}
		return Array.from(allNames);
	}

	/** Finds symbols with a small Levenshtein distance to the given name. */
	public findSimilarSymbols(name: string, maxDistance = 2): string[] {
		const allSymbols = this.getAllSymbolNames();
		const suggestions: { name: string; distance: number }[] = [];

		for (const symbolName of allSymbols) {
			const distance = levenshteinDistance(name, symbolName);
			if (distance <= maxDistance) suggestions.push({ name: symbolName, distance });
		}

		// Sort by distance to show the closest match first
		suggestions.sort((a, b) => a.distance - b.distance);

		return suggestions.map((s) => s.name);
	}

	/**
	 * The symbols by namespace, for the symbol file: keyed by its name (`global` for the default one),
	 * followed by its metadata if it has some (`GFX [BASE=8192, KIND=screen]`). Each symbol is
	 * `<kind> <type> = <value> ;<file>:<line>:<column>`, its kind `var`, `const` or `label`. A relocatable value's
	 * type is `reloc`, its value its segment and offset: `label reloc = CODE+$0012`.
	 * A `.proc`'s symbols follow its name, as local labels do: `CLEAR.LOOP`.
	 */
	public getDict() {
		const dict: Record<string, Record<string | symbol, SymbolValue>> = {};

		for (const [namespace, symbolDict] of this.symbols.entries()) {
			let displayName = namespace === INTERNAL_GLOBAL ? "global" : namespace;
			const metadata = this.namespaceMetadata.get(namespace);
			if (metadata) {
				const metaStr = Object.entries(metadata)
					.map(([k, v]) => `${k}=${v}`)
					.join(", ");
				if (metaStr) displayName = `${displayName} [${metaStr}]`;
			}

			const nsDict: Record<string | symbol, SymbolValue> = {};
			this.addToDict(nsDict, symbolDict, "");
			dict[displayName] = nsDict;
		}

		return dict;
	}

	/** Writes the symbols of `scope` into `nsDict`, each name after `prefix`, and those of the `.proc`s among them after theirs. */
	private addToDict(nsDict: Record<string | symbol, SymbolValue>, scope: Map<string, PASymbol>, prefix: string) {
		for (const symbol of scope.values()) {
			// A function is neither a value nor an address: nothing for the symbol file.
			if (symbol.name === "*" || symbol.value instanceof UserFunction) continue;
			let value = "";
			switch (typeof symbol.value) {
				case "number":
					value = `number = $${getHex(symbol.value)}`;
					break;
				case "string":
					value = `string = ${JSON.stringify(symbol.value)}`;
					break;
				case "object":
					if (symbol.value instanceof RelocValue) value = `reloc = ${symbol.value}`;
					else if (Array.isArray(symbol.value)) value = `array = ${JSON.stringify(symbol.value)}`;
					else value = `object = ${JSON.stringify(symbol.value)}`;
					break;
				case "undefined":
					value = "undefined";
					break;
			}
			const kind = symbol.isLabel ? "label" : symbol.isConstant ? "const" : "var";
			// A constant given to the assembler has a file but no line.
			const site = symbol.line === undefined ? symbol.source : `${symbol.source}:${symbol.line}:${symbol.column}`;
			nsDict[prefix + symbol.name] = `${kind} ${value} ;${site}`;

			// A closed `.proc`'s scope is kept aside for the next pass, which fills it again.
			const procScope = symbol.isLabel ? this.savedSymbols.get(PROC_SCOPE_PREFIX + this.fullPath(symbol)) : undefined;
			if (procScope) this.addToDict(nsDict, procScope, `${prefix}${symbol.name}.`);
		}
	}
}

/** Calculates the Levenshtein distance between two strings (optimized). */
function levenshteinDistance(name: string, symbolName: string): number {
	// Early exits for common cases
	if (name === symbolName) return 0;
	if (name.length === 0) return symbolName.length;
	if (symbolName.length === 0) return name.length;

	let a: string;
	let b: string;

	// Ensure 'name' is the shorter string (optimize space)
	if (name.length > symbolName.length) {
		[a, b] = [symbolName, name];
	} else {
		[a, b] = [name, symbolName];
	}

	const aLen = a.length;
	const bLen = b.length;

	// Use two rows instead of full matrix
	// First row is initialized to 0..aLen
	let prevRow = Array.from({ length: aLen + 1 }, (_, i) => i);
	let currRow = Array.from({ length: aLen + 1 }, () => 0);

	// Calculate distances
	for (let j = 1; j <= bLen; j++) {
		currRow[0] = j;

		for (let i = 1; i <= aLen; i++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			currRow[i] = Math.min(
				currRow[i - 1]! + 1, // deletion
				prevRow[i]! + 1, // insertion
				prevRow[i - 1]! + cost, // substitution
			);
		}

		// Swap rows (reuse arrays)
		[prevRow, currRow] = [currRow, prevRow];
	}

	return prevRow[aLen]!;
}
