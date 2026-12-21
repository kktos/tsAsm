/**
 * navigation.ts
 *
 * * Cmd+click on a name goes to its definition, its hover tells what it is, Shift+F12 lists its references, and the
 *   cursor on it highlights its uses in the file: from the projects' indexes.
 * * F2 renames a symbol: see `rename.ts`.
 * * Completion and signature help: see `completion.ts`.
 * * The colours of the names the assembly resolved: see `semantic.ts`.
 * * Each line's address, as an inlay hint: see `addresses.ts`.
 * * The hover on a mnemonic, its forms and opcodes on the current CPU: see `instructions.ts`.
 * * Folding by blocks, routines and comments: see `folding.ts`.
 * * The outline (Cmd+Shift+O) and the breadcrumbs: a file's blocks from its text, its symbols from the indexes; the
 *   workspace's symbols (Cmd+T).
 */

import * as vscode from "vscode";
import { scanBlocks } from "../cli/format/blocks";
import { lineHints } from "./addresses";
import { type Completion, type CompletionKind, complete, type SourceContext, signatureAt } from "./completion";
import { foldingRanges } from "./folding";
import { instructionHover } from "./instructions";
import { type Language, language } from "./language";
import { buildOutline, type OutlineKind, type OutlineNode, type Range, workspaceSymbols } from "./outline";
import type { Place } from "./places";
import type { Projects } from "./projects";
import { semanticTokens, TOKEN_MODIFIERS, TOKEN_TYPES } from "./semantic";
import { distinctEntries, hoverText } from "./symbol-index";

const SELECTOR = { language: "tsasm" };

export function registerNavigation(projects: Projects): vscode.Disposable[] {
	const readSource = (file: string) => projects.readSource(file);
	// The language, from the assembler's code: built once, when first asked for.
	let lang: Language | undefined;
	const sourceContext = (document: vscode.TextDocument, position: vscode.Position): SourceContext => {
		lang ??= language();
		return {
			text: document.getText(),
			line: position.line + 1,
			column: position.character + 1,
			language: lang,
			file: document.uri.fsPath,
			...projects.sourceContext(document.uri),
		};
	};
	return [
		vscode.languages.registerCompletionItemProvider(
			SELECTOR,
			{
				provideCompletionItems(document, position) {
					return complete(sourceContext(document, position)).map((item) => completionItem(item, position.line));
				},
			},
			".",
			":",
		),
		vscode.languages.registerSignatureHelpProvider(
			SELECTOR,
			{
				provideSignatureHelp(document, position) {
					const signature = signatureAt(sourceContext(document, position), readSource);
					if (!signature) return undefined;
					const { documentation, parameterDocumentation } = signature;
					const summary = documentation && parameterDocumentation ? new vscode.MarkdownString(documentation) : documentation;
					const information = new vscode.SignatureInformation(signature.label, summary);
					information.parameters = signature.parameters.map((offsets, index) => {
						const description = parameterDocumentation?.[index];
						return new vscode.ParameterInformation(offsets, description ? new vscode.MarkdownString(description) : undefined);
					});
					const help = new vscode.SignatureHelp();
					help.signatures = [information];
					help.activeSignature = 0;
					help.activeParameter = signature.active;
					return help;
				},
			},
			{ triggerCharacters: ["(", ",", " "], retriggerCharacters: [","] },
		),
		vscode.languages.registerDefinitionProvider(SELECTOR, {
			provideDefinition(document, position) {
				const entries = distinctEntries(projects.entriesAt(document.uri, position));
				const targets = new Map(entries.map(({ place, target }) => [JSON.stringify(target), { place, target }]));
				return [...targets.values()].map(({ place, target }): vscode.LocationLink => ({
					originSelectionRange: range(place),
					targetUri: vscode.Uri.file(target.file),
					targetRange: range(target),
					targetSelectionRange: range(target),
				}));
			},
		}),
		vscode.languages.registerReferenceProvider(SELECTOR, {
			provideReferences(document, position, context) {
				return projects
					.referencesAt(document.uri, position, context.includeDeclaration)
					.map((place) => new vscode.Location(vscode.Uri.file(place.file), range(place)));
			},
		}),
		vscode.languages.registerDocumentHighlightProvider(SELECTOR, {
			provideDocumentHighlights(document, position) {
				return projects.highlightsAt(document.uri, position).map((place) => new vscode.DocumentHighlight(range(place)));
			},
		}),
		vscode.languages.registerDocumentSymbolProvider(SELECTOR, {
			provideDocumentSymbols(document) {
				return buildOutline(scanBlocks(document.getText()), projects.definitionsIn(document.uri)).map(documentSymbol);
			},
		}),
		vscode.languages.registerDocumentSemanticTokensProvider(
			SELECTOR,
			{
				// The names come from the assemblies.
				onDidChangeSemanticTokens: projects.onDidAssemble,
				provideDocumentSemanticTokens(document) {
					const builder = new vscode.SemanticTokensBuilder(LEGEND);
					for (const { line, column, length, type, modifiers } of semanticTokens(projects.entriesIn(document.uri), document.getText())) {
						const bits = modifiers.reduce((all, modifier) => all | (1 << TOKEN_MODIFIERS.indexOf(modifier)), 0);
						builder.push(line - 1, column - 1, length, TOKEN_TYPES.indexOf(type), bits);
					}
					return builder.build();
				},
			},
			LEGEND,
		),
		vscode.languages.registerInlayHintsProvider(SELECTOR, {
			// The addresses come from the assemblies.
			onDidChangeInlayHints: projects.onDidAssemble,
			provideInlayHints(document, range) {
				return lineHints(projects.hintsIn(document.uri), scanBlocks(document.getText()))
					.filter(({ line }) => line - 1 >= range.start.line && line - 1 <= range.end.line && line <= document.lineCount)
					.map(({ line, text, tooltip }) => {
						const hint = new vscode.InlayHint(document.lineAt(line - 1).range.end, text);
						hint.paddingLeft = true;
						hint.tooltip = tooltip;
						return hint;
					});
			},
		}),
		vscode.languages.registerFoldingRangeProvider(SELECTOR, {
			// The labels' folds come from the assemblies.
			onDidChangeFoldingRanges: projects.onDidAssemble,
			provideFoldingRanges(document) {
				const labels = projects
					.definitionsIn(document.uri)
					.filter(({ symbol }) => symbol.kind === "label" && !symbol.name.includes("."))
					.map(({ target }) => target.line);
				return foldingRanges(document.getText(), scanBlocks(document.getText()), labels).map(
					({ start, end, kind }) => new vscode.FoldingRange(start - 1, end - 1, kind ? FOLDING_KINDS[kind] : undefined),
				);
			},
		}),
		vscode.languages.registerWorkspaceSymbolProvider({
			provideWorkspaceSymbols(query) {
				const { definitions, namespaces } = projects.workspaceDefinitions();
				return workspaceSymbols(definitions, namespaces, query).map(
					({ name, kind, container, place }) =>
						new vscode.SymbolInformation(name, SYMBOL_KINDS[kind], container ?? "", new vscode.Location(vscode.Uri.file(place.file), range(place))),
				);
			},
		}),
		vscode.languages.registerRenameProvider(SELECTOR, {
			async prepareRename(document, position) {
				const { place, placeholder } = await projects.prepareRename(document.uri, position);
				return { range: range(place), placeholder };
			},
			async provideRenameEdits(document, position, newName) {
				const edit = new vscode.WorkspaceEdit();
				for (const { place, text, unread } of await projects.renameEdits(document.uri, position, newName)) {
					const metadata = unread ? { needsConfirmation: true, label: UNREAD, description: UNREAD_WHY } : undefined;
					edit.replace(vscode.Uri.file(place.file), range(place), text, metadata);
				}
				return edit;
			},
		}),
		vscode.languages.registerHoverProvider(SELECTOR, {
			provideHover(document, position) {
				const entries = distinctEntries(projects.entriesAt(document.uri, position));
				const [first] = entries;
				if (!first) return undefined;
				const text = hoverText(entries, (file) => vscode.workspace.asRelativePath(file), readSource);
				return new vscode.Hover(new vscode.MarkdownString(text), range(first.place));
			},
		}),
		vscode.languages.registerHoverProvider(SELECTOR, {
			provideHover(document, position) {
				// The line's bytes, from the last assembly: its form among the mnemonic's.
				const hint = projects.hintsIn(document.uri).find(({ place, bytes }) => place.line === position.line + 1 && bytes);
				const line = hint?.bytes ? { bytes: hint.bytes, runs: hint.runs } : undefined;
				const hover = instructionHover(sourceContext(document, position), line);
				if (!hover) return undefined;
				return new vscode.Hover(new vscode.MarkdownString(hover.text), new vscode.Range(position.line, hover.start - 1, position.line, hover.end - 1));
			},
		}),
	];
}

const UNREAD = "Not read by the assembly";
const UNREAD_WHY = "The name, where the last assembly didn't read it: an .if branch not taken, a macro not called, .def().";

const COMPLETION_KINDS: Record<CompletionKind, vscode.CompletionItemKind> = {
	mnemonic: vscode.CompletionItemKind.Keyword,
	directive: vscode.CompletionItemKind.Keyword,
	macro: vscode.CompletionItemKind.Module,
	label: vscode.CompletionItemKind.Field,
	constant: vscode.CompletionItemKind.Constant,
	variable: vscode.CompletionItemKind.Variable,
	function: vscode.CompletionItemKind.Method,
	"system function": vscode.CompletionItemKind.Function,
	"system variable": vscode.CompletionItemKind.Property,
	namespace: vscode.CompletionItemKind.Module,
	enum: vscode.CompletionItemKind.Enum,
	option: vscode.CompletionItemKind.Property,
	cpu: vscode.CompletionItemKind.EnumMember,
};

function completionItem(completion: Completion, line: number): vscode.CompletionItem {
	const item = new vscode.CompletionItem(completion.label, COMPLETION_KINDS[completion.kind]);
	item.insertText = completion.snippet ? new vscode.SnippetString(completion.insert) : completion.insert;
	item.range = new vscode.Range(line, completion.start - 1, line, completion.end - 1);
	if (completion.detail) item.detail = completion.detail;
	if (completion.documentation) item.documentation = new vscode.MarkdownString(completion.documentation);
	if (completion.parameterHints) item.command = { command: "editor.action.triggerParameterHints", title: "Parameter hints" };
	return item;
}

const LEGEND = new vscode.SemanticTokensLegend([...TOKEN_TYPES], [...TOKEN_MODIFIERS]);

const FOLDING_KINDS = { comment: vscode.FoldingRangeKind.Comment, region: vscode.FoldingRangeKind.Region };

const SYMBOL_KINDS: Record<OutlineKind, vscode.SymbolKind> = {
	macro: vscode.SymbolKind.Module,
	proc: vscode.SymbolKind.Function,
	function: vscode.SymbolKind.Method,
	namespace: vscode.SymbolKind.Namespace,
	enum: vscode.SymbolKind.Enum,
	struct: vscode.SymbolKind.Struct,
	union: vscode.SymbolKind.Struct,
	segment: vscode.SymbolKind.Package,
	label: vscode.SymbolKind.Field,
	constant: vscode.SymbolKind.Constant,
	variable: vscode.SymbolKind.Variable,
};

function documentSymbol(node: OutlineNode): vscode.DocumentSymbol {
	const symbol = new vscode.DocumentSymbol(node.name, node.detail, SYMBOL_KINDS[node.kind], outlineRange(node.range), outlineRange(node.selection));
	symbol.children = node.children.map(documentSymbol);
	return symbol;
}

function outlineRange({ start, end }: Range): vscode.Range {
	return new vscode.Range(start.line - 1, start.column - 1, end.line - 1, end.column - 1);
}

function range({ line, column, endColumn }: Place): vscode.Range {
	return new vscode.Range(line - 1, column - 1, line - 1, endColumn - 1);
}
