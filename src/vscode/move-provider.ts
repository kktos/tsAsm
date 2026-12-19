/**
 * move-provider.ts
 *
 * * Moving or renaming a file or a folder in VS Code rewrites the paths of `.include`, `.incbin` and `.define … from`
 *   it breaks (moves.ts), in the same undoable edit as the move.
 * * A file moved outside VS Code (`git mv`, the Finder) isn't seen.
 */

import { readFileSync } from "node:fs";
import * as vscode from "vscode";
import { moveEdits } from "./moves";

export function registerMoves(): vscode.Disposable[] {
	return [vscode.workspace.onWillRenameFiles((event) => event.waitUntil(editsFor(event.files)))];
}

async function editsFor(files: readonly { oldUri: vscode.Uri; newUri: vscode.Uri }[]): Promise<vscode.WorkspaceEdit | undefined> {
	const moves = files
		.filter(({ oldUri, newUri }) => oldUri.scheme === "file" && newUri.scheme === "file")
		.map(({ oldUri, newUri }) => ({ from: oldUri.fsPath, to: newUri.fsPath }));
	if (moves.length === 0) return undefined;
	const sources = (await vscode.workspace.findFiles("**/*.asm", "**/node_modules/**")).map(({ fsPath }) => fsPath);
	// A file open in the editor is read from its buffer: its edits are in the buffer's offsets.
	const open = new Map(vscode.workspace.textDocuments.filter(({ uri }) => uri.scheme === "file").map((document) => [document.uri.fsPath, document]));
	const readText = (file: string) => {
		try {
			return open.get(file)?.getText() ?? readFileSync(file, "utf-8");
		} catch {
			return undefined;
		}
	};
	const edit = new vscode.WorkspaceEdit();
	const documents = new Map<string, vscode.TextDocument>();
	let any = false;
	for (const { file, start, end, text } of moveEdits(moves, sources, readText)) {
		let document = documents.get(file) ?? open.get(file);
		if (!document) {
			document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
			documents.set(file, document);
		}
		edit.replace(document.uri, new vscode.Range(document.positionAt(start), document.positionAt(end)), text);
		any = true;
	}
	return any ? edit : undefined;
}
