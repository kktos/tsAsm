/**
 * completion.ts
 *
 * * Completion: at a statement's start, the current CPU's mnemonics, the macros, the directives; in an operand, the
 *   symbols in scope (another namespace's as `gfx::sprite`), the local labels under the current global label, the
 *   system functions and variables; `.option`'s names and values, `.cpu`'s CPUs.
 * * Signature help on a call: a macro's, a function's, a system function's parameters.
 * * From the text before the cursor and the last good assembly's index. Without the vscode module, so it can be tested.
 */

import { isOptionName, optionValueChoices } from "../assembler/options";
import { type Block, scanBlocks } from "../cli/format/blocks";
import { blankComments } from "../cli/format/comments";
import type { Cpu, Language, SystemFunction } from "./language";
import { type ReadSource, symbolDocs } from "./symbol-docs";
import { type IndexEntry, valueText } from "./symbol-index";

export type CompletionKind =
	| "mnemonic"
	| "directive"
	| "macro"
	| "label"
	| "constant"
	| "variable"
	| "function"
	| "system function"
	| "system variable"
	| "namespace"
	| "enum"
	| "option"
	| "cpu";

export interface Completion {
	label: string;
	kind: CompletionKind;
	/** What's inserted: a snippet (`$1`) when `snippet`. */
	insert: string;
	snippet?: boolean;
	detail?: string;
	documentation?: string;
	/** The columns it replaces on the cursor's line, from 1, `end` after the last: what's typed of it. */
	start: number;
	end: number;
	/** Shows the call's parameters once inserted. */
	parameterHints?: boolean;
}

export interface SourceContext {
	/** The file's text, and the cursor's line and column, from 1. */
	text: string;
	line: number;
	column: number;
	language: Language;
	/** The CPU of the file's projects (`input.cpu`): undefined for a file in no project. */
	cpu?: string;
	/** The definitions of the file's projects, from their last good assembly. */
	definitions: IndexEntry[];
	/** The namespaces of the projects' files, as written. */
	namespaces: string[];
	/** The file's path, for its local labels. */
	file: string;
}

const IDENTIFIER = /^[A-Za-z_]\w*$/;
const SCOPES = /^(proc|macro|function) /;
const CPU_DIRECTIVES = new Set(["CPU", "SETCPU", "PROCESSOR"]);
const NUMERIC_DATA_DIRECTIVES = new Set(["DB", "BYTE", "DW", "WORD", "DL", "LONG"]);

/** The cursor's line, its code (comments made spaces) and its statement before the cursor. */
export function lineBefore(context: SourceContext) {
	const lineText = context.text.split("\n")[context.line - 1]?.replace(/\r$/, "") ?? "";
	const before = lineText.slice(0, context.column - 1);
	const code = blankComments(lineText).slice(0, context.column - 1);
	// In a comment: its chars are spaces in `code`.
	const inComment = code !== before;
	const blanked = code.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, (string) => " ".repeat(string.length));
	const inString = /["']/.test(blanked);
	const start = Math.max(blanked.lastIndexOf("{"), blanked.lastIndexOf("}")) + 1;
	return { before, code: blanked, inComment, inString, statement: blanked.slice(start) };
}

/** The words of a statement before what's being typed, its label left out: the first is its mnemonic, directive or macro. */
export function statementWords(statement: string, typed: string, isHead: (word: string) => boolean): { words: string[]; atHead: boolean } {
	const head = statement.slice(0, statement.length - typed.length);
	const words = head.trim().split(/\s+/).filter(Boolean);
	// `start:`, `:loop`, `:`, or a word that is no instruction, directive or macro, then a space: a label.
	const [first] = words;
	if (first !== undefined && (first.endsWith(":") || /^[:@!?~]/.test(first) || (!isHead(first) && !first.startsWith(".") && /\s$/.test(head)))) words.shift();
	return { words, atHead: words.length === 0 };
}

/** The CPU at the cursor: the last `.cpu` above it, else the project's; undefined (every CPU) for a file in no project. */
export function currentCpu(context: SourceContext): Cpu | undefined {
	const lines = blankComments(context.text)
		.split("\n")
		.slice(0, context.line - 1);
	const find = (name: string) => context.language.cpus.find(({ names }) => names.includes(name.replace(/^["']|["']$/g, "").toUpperCase()));
	for (const line of lines.reverse()) {
		const match = /(?:^|\s)\.(?:cpu|setcpu|processor)\s+(\S+)/i.exec(line);
		const cpu = match && find(match[1] as string);
		if (cpu) return cpu;
	}
	return context.cpu === undefined ? undefined : find(context.cpu);
}

/** The case to write a name in: as typed (`LD` → `LDA`), else as most of `samples`, else lower case. */
function caseOf(typed: string, samples: string[]): (name: string) => string {
	const lower = (name: string) => name.toLowerCase();
	const upper = (name: string) => name.toUpperCase();
	const letters = typed.replace(/[^A-Za-z]/g, "");
	if (letters) return letters === letters.toUpperCase() ? upper : lower;
	const uppers = samples.filter((word) => /[A-Z]/.test(word) && word === word.toUpperCase()).length;
	return uppers > samples.length - uppers ? upper : lower;
}

/** The first words of the file's statements, a label left out: to tell its case. */
function heads(text: string, keep: (word: string) => boolean): string[] {
	return blankComments(text)
		.split("\n")
		.map((line) => line.trim().split(/\s+/))
		.map((words) => (words[0]?.endsWith(":") ? words[1] : keep(words[0] ?? "") ? words[0] : words[1]) ?? "")
		.filter(keep);
}

/** The completions at the cursor. */
export function complete(context: SourceContext): Completion[] {
	const { before, code, inComment, inString, statement } = lineBefore(context);
	if (inComment || inString) return [];
	const { language } = context;
	const blocks = scanBlocks(context.text);
	const enumeration = blocks.findLast((block) => inEnumBody(block, context));
	const cpu = currentCpu(context);
	const cpus = cpu ? [cpu] : language.cpus;
	const mnemonics = new Set(cpus.flatMap(({ mnemonics }) => mnemonics));
	const macros = macroCalls(context, blocks);
	const isHead = (word: string) => mnemonics.has(word.toUpperCase()) || macros.has(word.toUpperCase());

	const typed = /(?:[A-Za-z_]\w*::)?[.:@!?~]?\w*$/.exec(before)?.[0] ?? "";
	const { words, atHead } = statementWords(statement, typed, isHead);
	const end = context.column;
	const at = (text: string) => ({ start: end - text.length, end });

	const memberStart = enumeration ? enumMemberStart(code, context.line, enumeration) : 0;
	if (enumeration && !/^\s*[A-Za-z_]\w*\s*=(?!=)/.test(code.slice(memberStart))) {
		if (enumeration.openingBrace || !typed.startsWith(".")) return [];
		const label = `.${caseOf(typed.slice(1), [])("END")}`;
		return [{ label, kind: "directive", insert: label, ...at(typed) }];
	}

	if (atHead && !enumeration) {
		if (typed.startsWith(".")) {
			const directives = [...language.directives, ...cpus.flatMap(({ directives }) => directives)];
			const write = caseOf(
				typed.slice(1),
				heads(context.text, (word) => word.startsWith(".")).map((word) => word.slice(1)),
			);
			return [...new Set(directives)].map((name) => ({ label: `.${write(name)}`, kind: "directive", insert: `.${write(name)}`, ...at(typed) }));
		}
		const write = caseOf(
			typed,
			heads(context.text, (word) => mnemonics.has(word.toUpperCase())),
		);
		const items: Completion[] = [...mnemonics].map((name) => ({ label: write(name), kind: "mnemonic", insert: write(name), ...at(typed) }));
		for (const {
			entry: { symbol },
			label,
		} of macros.values()) {
			items.push({ label, kind: "macro", insert: label, detail: symbol.parameters?.join(", ") ?? "", ...at(typed) });
		}
		return items;
	}

	// An option's name has dots: `local.prefix`.
	const option = /[\w.]*$/.exec(before)?.[0] ?? "";
	const optionWords = statementWords(statement, option, isHead).words;
	if (optionWords.length === 1 && optionWords[0]?.toUpperCase() === ".OPTION")
		return language.options.map(({ name, values }) => ({ label: name, kind: "option", insert: name, detail: values, ...at(option) }));
	const directive = words[0]?.startsWith(".") ? words[0].slice(1).toUpperCase() : undefined;
	if (directive && CPU_DIRECTIVES.has(directive) && words.length === 1)
		return language.cpus.map(({ name }) => ({ label: name, kind: "cpu", insert: name, ...at(typed) }));

	const spread = directive && NUMERIC_DATA_DIRECTIVES.has(directive) ? spreadPrefix(statement, directive) : undefined;
	if (spread !== undefined) return spreadCompletions(context, at(spread), blocks);

	const name = words[1]?.toLowerCase();
	const valueHead = before
		.slice(0, before.length - typed.length)
		.trimEnd()
		.split(/\s+/)
		.at(-1)
		?.toLowerCase();
	if (directive === "OPTION" && words.length === 2 && valueHead === name) {
		if (name === "charmap") {
			const definitions = context.definitions.filter(
				({ symbol, target }) =>
					symbol.kind === "function" && symbol.parameters?.length === 1 && (target.file !== context.file || target.line < context.line),
			);
			const range = at(typed);
			const functions = symbolsInScope({ ...context, definitions }, range, blocks)
				.filter(({ kind, label }) => kind === "function" && label.toLowerCase() !== "none")
				.map(({ label, detail }): Completion => ({ label, kind: "function", insert: label, detail, ...range }));
			return [{ label: "none", kind: "option", insert: "none", ...range }, ...functions];
		}
		if (name && isOptionName(name) && /^\w*$/.test(typed)) {
			const range = at(typed);
			const choices = optionValueChoices(name).map((value): Completion => ({
				label: String(value),
				kind: "option",
				insert: JSON.stringify(value),
				...range,
			}));
			return [...choices, ...symbolsInScope(context, range, blocks)];
		}
	}

	if (typed.startsWith(".")) return systemCompletions(language, at(typed), caseOf(typed.slice(1), []));
	const definitions = enumeration
		? context.definitions.filter(
				({ symbol, target }) =>
					symbol.namespace?.toUpperCase() !== enumeration.name?.toUpperCase() ||
					target.file !== context.file ||
					target.line < context.line ||
					(target.line === context.line && target.column <= memberStart) ||
					!insideBlock(enumeration, target.line, target.column),
			)
		: context.definitions;
	const qualified = /^([A-Za-z_]\w*)::/.exec(typed);
	if (qualified) {
		const namespace = (qualified[1] as string).toUpperCase();
		const symbols = distinct(definitions.filter(({ symbol }) => symbol.namespace?.toUpperCase() === namespace && isSymbol(symbol.kind)));
		return symbols.map((entry) => symbolCompletion(entry, nameOf(entry), at(typed.slice(qualified[0].length))));
	}
	if (/^[:@!?~]/.test(typed)) return localLabels(context, at(typed));
	return symbolsInScope({ ...context, definitions }, at(typed), blocks, enumeration?.name);
}

/** The bare name being typed after a data list element's spread operator. */
function spreadPrefix(statement: string, directive: string): string | undefined {
	const head = new RegExp(`\\.${directive}\\b`, "i").exec(statement);
	if (!head) return undefined;
	const start = listElementStart(statement, head.index + head[0].length);
	const spread = /^\s*\.\.\.\s*([A-Za-z_]\w*)?$/.exec(statement.slice(start));
	return spread ? (spread[1] ?? "") : undefined;
}

function spreadCompletions(context: SourceContext, range: { start: number; end: number }, blocks: Block[]): Completion[] {
	const enums = new Map<string, string>();
	for (const { symbol, target, written } of context.definitions) {
		if (symbol.kind === "enum" && target.file !== context.file) enums.set(symbol.name, written);
	}
	for (const { kind, name, closed, end } of blocks) {
		if (kind === "enum" && name && closed && (end.line < context.line || (end.line === context.line && end.column < context.column)))
			enums.set(name.toUpperCase(), name);
	}
	const symbols = symbolsInScope(context, range, blocks);
	for (const { label } of symbols) enums.delete(label.toUpperCase());
	const items = [...enums.values()].map((label): Completion => ({ label, kind: "enum", insert: label, ...range }));
	return items.concat(symbols, systemCompletions(context.language, range, caseOf("", [])));
}

/** The kinds of what an operand names. */
const isSymbol = (kind: string) => kind === "label" || kind === "constant" || kind === "variable" || kind === "function";

/** A name as its definition writes it, else as the assembler knows it (`.let "pos" + "X"` defines `POSX`). */
const nameOf = ({ written, symbol }: IndexEntry) => (IDENTIFIER.test(written) ? written : (symbol.name.split(/::|\./).at(-1) ?? symbol.name));

/** Each definition once: a file in two projects, a macro body's symbol at each call. */
function distinct(entries: IndexEntry[]): IndexEntry[] {
	const byKey = new Map(entries.map((entry) => [JSON.stringify([entry.symbol.kind, entry.symbol.namespace, entry.symbol.name]), entry]));
	return [...byKey.values()];
}

/** The spellings available at this call site. A local macro takes precedence over a global one. */
function macroCalls(context: SourceContext, blocks: Block[]) {
	const { namespace } = scopesAt(context, blocks);
	const calls = new Map<string, { entry: IndexEntry; label: string }>();
	const macros = distinct(context.definitions.filter(({ symbol }) => symbol.kind === "macro"));
	for (const entry of macros) {
		const { symbol } = entry;
		const qualifier = context.namespaces.find((name) => name.toUpperCase() === symbol.namespace) ?? symbol.namespace;
		const label = qualifier ? `${qualifier}::${entry.written}` : symbol.name.includes("::") ? symbol.name : entry.written;
		calls.set(label.toUpperCase(), { entry, label });
	}
	for (const entry of macros) {
		if (namespace && entry.symbol.namespace === namespace) calls.set(entry.symbol.name, { entry, label: entry.written });
	}
	return calls;
}

function symbolCompletion(entry: IndexEntry, label: string, range: { start: number; end: number }): Completion {
	const { symbol } = entry;
	if (symbol.kind === "function") {
		const parameters = symbol.parameters ?? [];
		return {
			label,
			kind: "function",
			insert: `${label}(${parameters.length > 0 ? "$1" : ""})`,
			snippet: true,
			detail: `(${parameters.join(", ")})`,
			parameterHints: parameters.length > 0,
			...range,
		};
	}
	const value = valueText(symbol.value);
	return { label, kind: symbol.kind as CompletionKind, insert: label, detail: value === undefined ? symbol.kind : `${symbol.kind} = ${value}`, ...range };
}

/** The scopes around the cursor, in upper case: its namespace, and the procs, macros and functions it's in (`PROC INIT`). */
function scopesAt(context: SourceContext, blocks: Block[]): { namespace?: string; scopes: Set<string> } {
	const scopes = new Set<string>();
	let namespace: string | undefined;
	for (const block of blocks) {
		const inside =
			(block.start.line < context.line || (block.start.line === context.line && block.start.column < context.column)) &&
			(block.end.line > context.line || (block.end.line === context.line && block.end.column >= context.column));
		if (!inside || !block.name) continue;
		if (block.kind === "namespace") namespace = block.name.toUpperCase();
		else if (block.kind === "proc" || block.kind === "macro" || block.kind === "function") scopes.add(`${block.kind} ${block.name}`.toUpperCase());
	}
	return namespace === undefined ? { scopes } : { namespace, scopes };
}

function insideBlock(block: Block, line: number, column: number): boolean {
	return (
		(block.start.line < line || (block.start.line === line && block.start.column < column)) &&
		(!block.closed || block.end.line > line || (block.end.line === line && block.end.column > column))
	);
}

function inEnumBody(block: Block, { line, column }: SourceContext): boolean {
	if (block.kind !== "enum" || !block.nameEnd || !insideBlock(block, line, column)) return false;
	const brace = block.openingBrace;
	return brace ? line > brace.line || (line === brace.line && column > brace.column) : line > block.nameEnd.line;
}

/** The offset after the opening brace or the last member separator before the cursor. */
function enumMemberStart(code: string, line: number, block: Block): number {
	return listElementStart(code, block.openingBrace?.line === line ? block.openingBrace.column : 0);
}

function listElementStart(code: string, start: number): number {
	let depth = 0;
	for (let index = start; index < code.length; index++) {
		const char = code[index];
		if (char === "(" || char === "[") depth++;
		else if (char === ")" || char === "]") depth--;
		else if (char === "," && depth <= 0) start = index + 1;
	}
	return start;
}

/** The symbols reachable by their bare name at the cursor, the other namespaces' qualified, and the namespaces. */
function symbolsInScope(context: SourceContext, range: { start: number; end: number }, blocks: Block[], enumName?: string): Completion[] {
	const { namespace, scopes } = scopesAt(context, blocks);
	const enumNamespace = enumName?.toUpperCase();
	const items: Completion[] = [];
	const spelled = new Map(context.namespaces.map((name) => [name.toUpperCase(), name]));
	for (const entry of distinct(context.definitions)) {
		const { symbol } = entry;
		if (!isSymbol(symbol.kind) || symbol.name.includes(".") || symbol.name.includes("::")) continue;
		const owner = symbol.namespace;
		if (owner === undefined || owner.toUpperCase() === namespace || owner.toUpperCase() === enumNamespace)
			items.push(symbolCompletion(entry, nameOf(entry), range));
		else if (SCOPES.test(owner)) {
			if (scopes.has(owner.toUpperCase())) items.push(symbolCompletion(entry, nameOf(entry), range));
		} else items.push(symbolCompletion(entry, `${spelled.get(owner.toUpperCase()) ?? owner}::${nameOf(entry)}`, range));
	}
	for (const name of new Set(spelled.values())) items.push({ label: `${name}::`, kind: "namespace", insert: `${name}::`, ...range });
	return items;
}

/** The local labels under the global label before the cursor, in its file. */
function localLabels(context: SourceContext, range: { start: number; end: number }): Completion[] {
	const inFile = context.definitions.filter(({ target, symbol }) => target.file === context.file && symbol.kind === "label");
	const globals = inFile.filter(({ symbol, target }) => !symbol.name.includes(".") && target.line <= context.line);
	const global = globals.sort((a, b) => a.target.line - b.target.line).at(-1);
	if (!global) return [];
	const prefix = `${global.symbol.name}.`;
	return distinct(inFile.filter(({ symbol }) => symbol.name.startsWith(prefix))).map((entry) => ({
		label: entry.written,
		kind: "label",
		insert: entry.written,
		detail: `label = ${valueText(entry.symbol.value)}`,
		...range,
	}));
}

/** The system functions and variables, after a dot. */
function systemCompletions(language: Language, range: { start: number; end: number }, write: (name: string) => string): Completion[] {
	const functions = language.functions.map((fn): Completion => ({
		label: `.${write(fn.name)}`,
		kind: "system function",
		insert: `.${write(fn.name)}(${fn.maxArgs > 0 ? "$1" : ""})`,
		snippet: true,
		detail: systemSignature(fn, write).label,
		documentation: fn.description,
		parameterHints: fn.maxArgs > 0,
		...range,
	}));
	const variables = language.variables.map(({ name, description }): Completion => ({
		label: `.${write(name)}`,
		kind: "system variable",
		insert: `.${write(name)}`,
		documentation: description,
		...range,
	}));
	return [...functions, ...variables];
}

export interface Signature {
	label: string;
	/** Each parameter's offsets in `label`, the end after its last char. */
	parameters: [number, number][];
	/** The parameter the cursor is at. */
	active: number;
	documentation?: string;
	/** Parameter documentation in the signature's parameter order. */
	parameterDocumentation?: (string | undefined)[];
}

/** A signature from its name and its parameters' texts, `open` and `close` around them. */
function signature(name: string, parameters: string[], open: string, close: string): Omit<Signature, "active"> {
	let label = `${name}${open}`;
	const offsets: [number, number][] = [];
	parameters.forEach((parameter, index) => {
		if (index > 0) label += ", ";
		offsets.push([label.length, label.length + parameter.length]);
		label += parameter;
	});
	return { label: label + close, parameters: offsets };
}

/** `.pad(value, width, fill?)`: an optional parameter has a `?`, a repeated one `…`. */
function systemSignature(fn: SystemFunction, write: (name: string) => string = (name) => name.toLowerCase()): Omit<Signature, "active"> {
	const texts = fn.parameters.map((name, index) => {
		if (index === fn.parameters.length - 1 && fn.maxArgs === Number.POSITIVE_INFINITY) return `${name}…`;
		return index >= fn.minArgs ? `${name}?` : name;
	});
	return signature(`.${write(fn.name)}`, texts, "(", ")");
}

/** The signature of the call the cursor is in, and its parameter there: a function's in `( )`, a macro's in its operands. */
export function signatureAt(context: SourceContext, readSource?: ReadSource): Signature | undefined {
	const { inComment, inString, statement } = lineBefore(context);
	if (inComment || inString) return undefined;
	const blocks = scanBlocks(context.text);
	const macros = macroCalls(context, blocks);
	const { namespace, scopes } = scopesAt(context, blocks);
	const namedFunction = (name: string, qualifier?: string) => {
		const key = name.toUpperCase();
		const owner = qualifier?.toUpperCase();
		const owners = owner === undefined ? [...scopes].reverse().concat(namespace ?? "", "") : [owner === "GLOBAL" ? "" : owner];
		for (const scope of owners) {
			const entry = context.definitions.find(({ symbol }) => symbol.name.toUpperCase() === key && (symbol.namespace?.toUpperCase() ?? "") === scope);
			if (entry) return entry.symbol.kind === "function" ? entry : undefined;
		}
		return undefined;
	};

	// The innermost `(` not closed, and the commas after it at its depth.
	const opens: { at: number; commas: number }[] = [];
	let brackets = 0;
	for (let index = 0; index < statement.length; index++) {
		const char = statement[index];
		if (char === "(") opens.push({ at: index, commas: 0 });
		else if (char === ")") opens.pop();
		else if (char === "[") brackets++;
		else if (char === "]") brackets--;
		else if (char === "," && brackets === 0 && opens.length > 0) (opens.at(-1) as { commas: number }).commas++;
	}
	const call = opens.at(-1);
	if (call) {
		const name = /(\.?[A-Za-z_]\w*)(?:::([A-Za-z_]\w*))?$/.exec(statement.slice(0, call.at));
		if (name) {
			const short = (name[2] ?? name[1]) as string;
			if (short.startsWith(".")) {
				const fn = context.language.functions.find(({ name: each }) => each === short.slice(1).toUpperCase());
				if (fn) return { ...systemSignature(fn), active: Math.min(call.commas, fn.parameters.length - 1), documentation: fn.description };
			}
			const fn = namedFunction(short, name[2] ? name[1] : undefined);
			if (fn) return documentedSignature({ entry: fn, label: fn.written }, "(", ")", call.commas, readSource);
			const macro = macros.get(name[0].toUpperCase());
			if (macro) return documentedSignature(macro, "(", ")", call.commas, readSource);
		}
	}

	// A macro call's operands, `clear $10, 2`.
	const cpu = currentCpu(context);
	const mnemonics = new Set((cpu ? [cpu] : context.language.cpus).flatMap(({ mnemonics }) => mnemonics));
	const isHead = (word: string) => mnemonics.has(word.toUpperCase()) || macros.has(word.toUpperCase());
	const words = statement.trim().split(/\s+/);
	const first = words[0]?.endsWith(":") || /^[:@!?~]/.test(words[0] ?? "") || (words[0] && !isHead(words[0]) && words.length > 1) ? 1 : 0;
	const head = words[first];
	if (!head || !/\s/.test(statement.slice(statement.indexOf(head) + head.length))) return undefined;
	const macro = macros.get(head.toUpperCase());
	if (!macro) return undefined;
	const operands = statement.slice(statement.indexOf(head) + head.length);
	let depth = 0;
	let commas = 0;
	for (const char of operands) {
		if (char === "(" || char === "[") depth++;
		else if (char === ")" || char === "]") depth--;
		else if (char === "," && depth === 0) commas++;
	}
	return documentedSignature(macro, " ", "", commas, readSource);
}

function documentedSignature(
	{ entry, label }: { entry: IndexEntry; label: string },
	open: string,
	close: string,
	active: number,
	readSource?: ReadSource,
): Signature {
	const parameters = [...(entry.symbol.parameters ?? [])];
	const result = withActive(signature(label, parameters, open, close), active);
	const docs = symbolDocs(entry.target, entry.symbol.kind, readSource);
	if (docs) {
		if (docs.summary) result.documentation = docs.summary;
		result.parameterDocumentation = parameters.map((parameter) => {
			const name = parameter
				.replace(/^\.\.\./, "")
				.split("=", 1)[0]
				?.trim()
				.toUpperCase();
			return docs.tags.param.find((doc) => doc.name.toUpperCase() === name)?.description;
		});
	}
	return result;
}

/** The signature with its parameter at `index`: the last for a rest parameter, `...args`. */
function withActive(base: Omit<Signature, "active">, index: number): Signature {
	const count = base.parameters.length;
	const last = base.parameters.at(-1);
	const rest = last !== undefined && base.label.slice(last[0], last[0] + 3) === "...";
	return { ...base, active: rest ? Math.min(index, count - 1) : index };
}
