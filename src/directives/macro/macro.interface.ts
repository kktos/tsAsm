import type { LocalOptions } from "../../assembler/options";
import type { NameLookupScope, Token } from "../../shared/lexer/lexer.class";
import type { IncludeStack } from "../../utils/error.utils";

/** Represents a defined Macro. */
export interface MacroDefinition {
	name: string;
	/** The namespace of a `.macro ::name` declaration. Its registry name includes this prefix. */
	namespace?: string;
	/** The named scopes where a qualified macro's body resolves its names. */
	definitionScope?: NameLookupScope;
	parameters: string[];
	/** The default of each parameter, aligned with `parameters`: none for a parameter that must be passed. Injected at the call, as written. */
	defaults: (Token[] | undefined)[];
	restParameter?: string;
	body: Token[];
	endPosition: number;
	/** The file the macro is defined in: its body tokens' lines are lines of this file. */
	file: string;
	/** Where its .MACRO directive is. */
	line: number | string;
	column: number;
	/** The `.include` directives its file was reached through. */
	includeStack: IncludeStack;
	/** The local options where it's defined: its body runs with them. */
	options: LocalOptions;
}
