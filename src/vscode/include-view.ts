/**
 * include-view.ts
 *
 * * Two views in the Explorer: "tsAsm Includes", each project's include tree from its source, and "tsAsm Included By",
 *   the files that include the active file, up to the source of each project that reads it.
 * * The trees are `include-tree.ts`'s, from the projects' last assemblies; a click opens the file, at the `.include`
 *   for what includes the active file.
 */

import { basename } from "node:path";
import * as vscode from "vscode";
import { type IncludeNode, includedBy, includesOf } from "./include-tree";
import type { Projects } from "./projects";

type Element = { kind: "project"; project: string; node: IncludeNode } | { kind: "file"; node: IncludeNode; upward: boolean };

export function registerIncludeViews(projects: Projects): vscode.Disposable[] {
	const downward = new IncludeProvider(projects, false);
	const upward = new IncludeProvider(projects, true);
	const included = vscode.window.createTreeView("tsasm.includedBy", { treeDataProvider: upward });
	const updateMessage = () => {
		if (!activeFile()) included.message = "Open a source file to see what includes it.";
		else included.message = upward.getChildren().length === 0 ? "No project reads this file." : undefined;
	};
	updateMessage();
	return [
		downward,
		upward,
		included,
		vscode.window.createTreeView("tsasm.includes", { treeDataProvider: downward }),
		vscode.window.onDidChangeActiveTextEditor(() => {
			upward.refresh();
			updateMessage();
		}),
		projects.onDidAssemble(() => {
			downward.refresh();
			upward.refresh();
			updateMessage();
		}),
	];
}

/** The path of the active tsAsm source, if any. */
function activeFile(): string | undefined {
	const document = vscode.window.activeTextEditor?.document;
	return document?.languageId === "tsasm" && document.uri.scheme === "file" ? document.uri.fsPath : undefined;
}

class IncludeProvider implements vscode.TreeDataProvider<Element>, vscode.Disposable {
	private readonly changed = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.changed.event;

	constructor(
		private readonly projects: Projects,
		private readonly upward: boolean,
	) {}

	dispose(): void {
		this.changed.dispose();
	}

	refresh(): void {
		this.changed.fire();
	}

	getChildren(element?: Element): Element[] {
		if (element) return element.node.children.map((node) => ({ kind: "file", node, upward: this.upward }));
		const active = this.upward ? activeFile() : undefined;
		if (this.upward && !active) return [];
		return this.projects.includeGraphs().flatMap(({ project, source, edges }) => {
			if (!this.upward) return [{ kind: "project" as const, project, node: includesOf(edges, source) }];
			// A file the project doesn't read has no tree; the source is the root of its own.
			const node = includedBy(edges, active as string);
			return node.children.length > 0 || source === active ? [{ kind: "project" as const, project, node }] : [];
		});
	}

	getTreeItem(element: Element): vscode.TreeItem {
		const { node } = element;
		const relative = vscode.workspace.asRelativePath(node.file);
		const collapsible = node.children.length > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None;
		if (element.kind === "project") {
			const item = new vscode.TreeItem(basename(element.project), collapsible);
			// The source, for what a project includes; the project file's folder.
			item.description = this.upward ? vscode.workspace.asRelativePath(element.project).replace(/[^/]*$/, "") || undefined : relative;
			item.iconPath = new vscode.ThemeIcon("project");
			item.tooltip = `${element.project}\nSource: ${relative}`;
			item.resourceUri = vscode.Uri.file(node.file);
			item.command = { command: "vscode.open", title: "Open", arguments: [vscode.Uri.file(element.project)] };
			return item;
		}
		const item = new vscode.TreeItem(basename(node.file), collapsible);
		item.resourceUri = vscode.Uri.file(node.file);
		item.description = relative.replace(/[^/]*$/, "") || undefined;
		item.iconPath = vscode.ThemeIcon.File;
		const { at } = node;
		if (!at) {
			item.command = { command: "vscode.open", title: "Open", arguments: [vscode.Uri.file(node.file)] };
		} else if (element.upward) {
			// The including file, at its `.include`.
			item.description = `${basename(node.file)}:${at.line}`;
			item.tooltip = `${relative}:${at.line}`;
			item.command = { command: "vscode.open", title: "Open", arguments: [vscode.Uri.file(node.file), selection(at.line, at.column)] };
		} else {
			item.tooltip = `${relative}\nIncluded at ${vscode.workspace.asRelativePath(at.file)}:${at.line}`;
			item.command = { command: "vscode.open", title: "Open", arguments: [vscode.Uri.file(node.file)] };
		}
		return item;
	}
}

function selection(line: number, column: number): { selection: vscode.Range } {
	const position = new vscode.Position(line - 1, column - 1);
	return { selection: new vscode.Range(position, position) };
}
