/**
 * path-provider.ts
 *
 * * The files of a folder complete the path of an `.include`, `.incbin` or `.define … from` as it's typed, folder after
 *   folder, and a path whose file isn't there has quick fixes: point it at a file of that name elsewhere in the workspace,
 *   or create the file of an `.include` (paths.ts).
 */

import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import * as vscode from "vscode";
import { findFileLinks, pathBeingTyped } from "./links";
import { type DirEntry, folderOf, pathChoices, pathFixes } from "./paths";

const SELECTORS = [{ language: "tsasm" }, { language: "tsasm-linker" }];

export function registerPaths(): vscode.Disposable[] {
	return SELECTORS.flatMap((selector) => [
		vscode.languages.registerCompletionItemProvider(selector, { provideCompletionItems }, "/", '"', "'"),
		vscode.languages.registerCodeActionsProvider(selector, { provideCodeActions }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
	]);
}

function provideCompletionItems(document: vscode.TextDocument, position: vscode.Position): vscode.CompletionItem[] | undefined {
	// An untitled file has no directory its paths are relative to.
	if (document.isUntitled) return undefined;
	const linker = document.languageId === "tsasm-linker";
	const typing = pathBeingTyped(document.lineAt(position.line).text.slice(0, position.character), { linker });
	if (!typing) return undefined;
	const folder = folderOf(typing.typed);
	let entries: DirEntry[];
	try {
		entries = readdirSync(join(dirname(document.uri.fsPath), folder), { withFileTypes: true }).map((entry) => ({
			name: entry.name,
			folder: entry.isDirectory(),
		}));
	} catch {
		return undefined;
	}
	// What's typed after the last "/" is replaced, the folder before it is kept.
	const range = new vscode.Range(position.translate(0, folder.length - typing.typed.length), position);
	return pathChoices(typing.kind, entries, linker).map(({ name, folder: isFolder }, index) => {
		const item = new vscode.CompletionItem(isFolder ? `${name}/` : name, isFolder ? vscode.CompletionItemKind.Folder : vscode.CompletionItemKind.File);
		item.range = range;
		item.sortText = String(index).padStart(4, "0");
		// A folder goes on with its content.
		if (isFolder) item.command = { command: "editor.action.triggerSuggest", title: "Suggest" };
		return item;
	});
}

/** A glob that matches `name` only: its special chars in brackets. */
const literalGlob = (name: string) => name.replace(/[*?[\]{}()!]/g, (char) => `[${char}]`);

async function provideCodeActions(document: vscode.TextDocument, range: vscode.Range): Promise<vscode.CodeAction[]> {
	if (document.isUntitled) return [];
	const directory = dirname(document.uri.fsPath);
	const text = document.getText();
	const actions: vscode.CodeAction[] = [];
	const diagnostics = vscode.languages.getDiagnostics(document.uri);
	for (const link of findFileLinks(text, { linker: document.languageId === "tsasm-linker" })) {
		const linkRange = new vscode.Range(document.positionAt(link.start), document.positionAt(link.end));
		// A path's file is where the assembler reads it, as for the link: relative to the file, a leading "/" too.
		if (!linkRange.intersection(range) || existsSync(join(directory, link.path))) continue;
		const candidates = (await vscode.workspace.findFiles(`**/${literalGlob(basename(link.path))}`, "**/node_modules/**", 50)).map(({ fsPath }) => fsPath);
		const quote = text[link.start - 1] as string;
		for (const { action, target, text: written } of pathFixes(document.uri.fsPath, link.path, link.kind, quote, candidates)) {
			const shown = vscode.workspace.asRelativePath(target);
			const fix = new vscode.CodeAction(action === "create" ? `Create ${shown}` : `Point to ${shown}`, vscode.CodeActionKind.QuickFix);
			fix.edit = new vscode.WorkspaceEdit();
			if (action === "create") fix.edit.createFile(vscode.Uri.file(target), { ignoreIfExists: true });
			else fix.edit.replace(document.uri, linkRange, written as string);
			fix.diagnostics = diagnostics.filter((diagnostic) => diagnostic.range.start.line === linkRange.start.line);
			actions.push(fix);
		}
	}
	return actions;
}
