import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { name, version } from "../../../package.json";
import { DEFAULT_OPTIONS, OPTION_SHORT_NAMES, type OptionName } from "../../assembler/options";
import { parseCliArgs } from "../../cli/args";
import colors from "../../cli/colors";

class ExitError extends Error {}

let errors: string[];

beforeEach(() => {
	errors = [];
	vi.spyOn(process, "exit").mockImplementation(() => {
		throw new ExitError();
	});
	vi.spyOn(console, "error").mockImplementation((message: string) => errors.push(message));
});

afterEach(() => {
	vi.restoreAllMocks();
});

const parse = (...argv: string[]) => parseCliArgs(argv);

// The errors parseCliArgs prints before it exits, without their colour
function parseErrors(...argv: string[]): string[] {
	errors = [];
	expect(() => parse(...argv)).toThrow(ExitError);
	return errors.map(stripVTControlCharacters);
}

describe("CLI help and version", () => {
	it.each(["--version", "-v"])("prints the name and version with %s without requiring a project file", (flag) => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		expect(() => parse(flag)).toThrow(ExitError);
		expect(log).toHaveBeenCalledExactlyOnceWith(colors.cyan(`${name} v${version}`));
		expect(process.exit).toHaveBeenCalledWith(0);
		expect(errors).toEqual([]);
	});

	it("starts help with the name and version and lists the version option", () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		expect(() => parse("--help")).toThrow(ExitError);
		expect(log.mock.calls[0]?.[0]?.split("\n")[0]).toBe(colors.cyan(`${name} v${version}`));
		expect(log.mock.calls[0]?.[0]).toContain("-v, --version");
		expect(process.exit).toHaveBeenCalledWith(0);
	});
});

describe("CLI args: .option values", () => {
	it("has no option by default", () => {
		expect(parse("proj.yaml").options).toEqual({});
	});

	it("takes -O <name>=<value>", () => {
		expect(parse("proj.yaml", "-O", "listing.data=fold").options).toEqual({ "listing.data": "fold" });
	});

	it("takes --<name> <value> and --<name>=<value>", () => {
		expect(parse("--listing.data", "fold", "proj.yaml").options).toEqual({ "listing.data": "fold" });
		expect(parse("proj.yaml", "--listing.case=lower").options).toEqual({ "listing.case": "lower" });
	});

	it("takes the short names wherever a full name works", () => {
		expect(parse("proj.yaml", "-O", "ld=fold", "--lc", "source", "--lp=@").options).toEqual({
			"listing.data": "fold",
			"listing.case": "source",
			"local.prefix": "@",
		});
	});

	it("reads function.recursion as a whole number from 0 to 256", () => {
		expect(parse("proj.yaml", "--fr", "0").options).toEqual({ "function.recursion": 0 });
		expect(parseErrors("proj.yaml", "-O", "function.recursion=300")).toEqual(["ERROR: 'function.recursion' must be a whole number from 0 to 256."]);
	});

	it("reads repeat.start and for.start as numbers", () => {
		expect(parse("proj.yaml", "-O", "rs=0", "--for.start", "1").options).toEqual({ "repeat.start": 0, "for.start": 1 });
	});

	it("keeps the project name and the other flags", () => {
		const args = parse("-O", "ld=fold", "proj.yaml", "--link", "false");
		expect(args.projectName).toBe("proj.yaml");
		expect(args.link).toBe(false);
	});

	it("lists the known options for an unknown one", () => {
		expect(parseErrors("proj.yaml", "-O", "listing.fold=1")).toEqual([
			"ERROR: Unknown option 'listing.fold': the options are local.prefix (lp), anon.marker (am), listing.case (lc), listing.data (ld), repeat.start (rs), for.start (fs), function.recursion (fr).",
		]);
		expect(parseErrors("proj.yaml", "--fold")).toEqual([
			"ERROR: Unknown option: --fold. The .option names are local.prefix (lp), anon.marker (am), listing.case (lc), listing.data (ld), repeat.start (rs), for.start (fs), function.recursion (fr); see --help for the others.",
		]);
	});

	it("says what the value must be, as for the project file and .option", () => {
		expect(parseErrors("proj.yaml", "--ld", "compact")).toEqual(["ERROR: 'listing.data' must be one of 'expand', 'fold'."]);
		expect(parseErrors("proj.yaml", "-O", "rs=2")).toEqual(["ERROR: 'repeat.start' must be one of 0, 1."]);
		expect(parseErrors("proj.yaml", "-O", "fs=one")).toEqual(["ERROR: 'for.start' must be one of 0, 1."]);
	});

	it("rejects an option given twice, by any of its names", () => {
		expect(parseErrors("proj.yaml", "-O", "ld=fold", "--listing.data", "expand")).toEqual(["ERROR: The option 'listing.data' is given twice."]);
	});

	it("rejects -O without <name>=<value> and --<name> without a value", () => {
		expect(parseErrors("proj.yaml", "-O", "ld")).toEqual(["ERROR: Invalid value for -O: 'ld'. Expected <option>=<value>, e.g. -O listing.data=fold."]);
		expect(parseErrors("proj.yaml", "--ld")).toEqual(["ERROR: Missing value for --ld."]);
	});
});

describe("CLI args: symbols", () => {
	it("has no symbol by default", () => {
		expect(parse("proj.yaml").symbols).toEqual({});
	});

	it("takes -D <symbol>=<value>, the value read as in the project file", () => {
		expect(parse("proj.yaml", "-D", "DISK_KB=140", "-D", "START=$0800", "-D", "NAME=conan", "-D", "LIST=[1, 2]", "-D", "ON=true").symbols).toEqual({
			DISK_KB: 140,
			START: 0x800,
			NAME: "conan",
			LIST: [1, 2],
			ON: true,
		});
	});

	it("keeps an empty value: the assembler says it has none", () => {
		expect(parse("proj.yaml", "-D", "DISK_KB=").symbols).toEqual({ DISK_KB: undefined });
	});

	it("stops a -D without a name and a value", () => {
		expect(parseErrors("proj.yaml", "-D", "DISK_KB")).toEqual(["ERROR: Invalid value for -D: 'DISK_KB'. Expected <symbol>=<value>, e.g. -D DISK_KB=140."]);
		expect(parseErrors("proj.yaml", "-D", "=140")).toEqual(["ERROR: Invalid value for -D: '=140'. Expected <symbol>=<value>, e.g. -D DISK_KB=140."]);
	});

	it("stops a symbol given twice, in any case", () => {
		expect(parseErrors("proj.yaml", "-D", "DISK_KB=140", "-D", "disk_kb=800")).toEqual(["ERROR: The symbol 'disk_kb' is given twice."]);
	});

	it("stops a value that isn't YAML", () => {
		expect(parseErrors("proj.yaml", "-D", "LIST=[1")).toEqual([
			"ERROR: Invalid value for -D LIST: unexpected end of the stream within a flow collection (1:3)",
		]);
	});
});

describe("Option short names", () => {
	const names = Object.keys(DEFAULT_OPTIONS) as OptionName[];

	it("every option has one", () => {
		expect(Object.keys(OPTION_SHORT_NAMES).sort()).toEqual([...names].sort());
	});

	it("are unique, and none is a full name or another flag", () => {
		const shortNames = Object.values(OPTION_SHORT_NAMES);
		expect(new Set(shortNames).size).toBe(shortNames.length);
		for (const shortName of shortNames) expect([...names, "link", "help", "version"]).not.toContain(shortName);
	});
});
