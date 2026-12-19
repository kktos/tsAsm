import { beforeEach, describe, expect, it } from "vitest";
import { Logger } from "../../helpers/logger.class";
import { MemorySink } from "../../helpers/memorysink.class";
import { Linker } from "../linker.class";

describe("Linker Script: several .OUTPUTs", () => {
	let linker: Linker;
	let sink: MemorySink;
	/** The files the script wrote, by name. */
	const link = (script: string) => {
		linker.link(script, new Logger({ sink }));
		return Object.fromEntries(linker.outputFiles.map((file) => [file.name, file.data]));
	};

	beforeEach(() => {
		linker = new Linker(0);
		sink = new MemorySink();
	});

	it("should write each output to its own file", () => {
		const files = link(`
			.OUTPUT "main.bin"
			.WRITE BYTES [1, 2]
			.OUTPUT "runtime.bin"
			.WRITE BYTES [3, 4, 5]
		`);
		expect(files).toEqual({ "main.bin": [1, 2], "runtime.bin": [3, 4, 5] });
	});

	it("should keep the order the script names the outputs in", () => {
		link(`
			.OUTPUT "b.bin"
			.OUTPUT "a.bin"
		`);
		expect(linker.outputFiles.map((file) => file.name)).toEqual(["b.bin", "a.bin"]);
	});

	it("should give each output its own FIXED size and PAD", () => {
		const files = link(`
			.OUTPUT "a.bin" FIXED 4 PAD $FF
			.WRITE BYTES [1]
			.OUTPUT "b.bin" FIXED 3
			.WRITE BYTES [2]
		`);
		expect(files).toEqual({ "a.bin": [1, 0xff, 0xff, 0xff], "b.bin": [2, 0, 0] });
	});

	it("should go back to an output by its name, and write after what is there", () => {
		const files = link(`
			.OUTPUT "a.bin"
			.WRITE BYTES [1]
			.OUTPUT "b.bin"
			.WRITE BYTES [2]
			.OUTPUT "a.bin"
			.WRITE BYTES [3]
		`);
		expect(files).toEqual({ "a.bin": [1, 3], "b.bin": [2] });
	});

	it("should give .PC and .IMAGE_END of the output being written", () => {
		link(`
			.OUTPUT "a.bin"
			.WRITE BYTES [1, 2, 3]
			.OUTPUT "b.bin"
			.WRITE BYTE 9
			.LOG .PC
			.LOG .IMAGE_END
			.OUTPUT "a.bin"
			.LOG .PC
			.LOG .IMAGE_END
		`);
		expect(sink.logs.filter((line) => /^\d+$/.test(line))).toEqual(["1", "1", "3", "3"]);
	});

	it("should keep the sections of each output with it", () => {
		const files = link(`
			.OUTPUT "a.bin" FIXED 4
			.SECTION S AT 2
			.WRITE BYTE 7
			.OUTPUT "b.bin" FIXED 4
			.WRITE BYTES [1, 1]
		`);
		expect(files).toEqual({ "a.bin": [0, 0, 7, 0], "b.bin": [1, 1, 0, 0] });
	});

	it("should write a segment to two outputs", () => {
		linker.addSegment("TABLE", { start: 0x100, size: 2 });
		linker.useSegment("TABLE");
		linker.writeBytes(0x100, [0xaa, 0xbb]);
		const files = link(`
			.OUTPUT "a.bin"
			.WRITE SEGMENT "TABLE"
			.OUTPUT "b.bin"
			.WRITE SEGMENT "TABLE"
		`);
		expect(files).toEqual({ "a.bin": [0xaa, 0xbb], "b.bin": [0xaa, 0xbb] });
	});

	it("should keep naming the output the script has written to before its first .OUTPUT", () => {
		expect(
			link(`
			.WRITE BYTES [1, 2]
			.OUTPUT "a.bin"
		`),
		).toEqual({ "a.bin": [1, 2] });
	});

	it("should refuse a size on an output already defined", () => {
		expect(() =>
			link(`
				.OUTPUT "a.bin"
				.OUTPUT "b.bin"
				.OUTPUT "a.bin" FIXED 4
			`),
		).toThrow("Output 'a.bin' is already defined: to write to it again, give its name alone, without FIXED or MAX.");
		expect(() =>
			link(`
				.OUTPUT "a.bin" MAX 4
				.OUTPUT "a.bin" MAX 4
			`),
		).toThrow("already defined");
	});

	it("should check the size of each output", () => {
		expect(() =>
			link(`
				.OUTPUT "a.bin" FIXED 2
				.OUTPUT "b.bin" FIXED 2
				.WRITE BYTES [1, 2, 3]
			`),
		).toThrow("Output file is too large. Max size is 2 bytes, but the linker output is 3 bytes");
	});
});
