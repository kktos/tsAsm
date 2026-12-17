import type { Token } from "../shared/lexer/lexer.class";
import { AsmError } from "../utils/error.utils";
import type { RelocValue } from "./reloc-value.class";

/** The layout of a scalar, byte sequence or embedded struct field. */
export type StructFieldData = {
	readonly size: number;
} & (
	| {
			readonly kind: "number" | "bytes";
			readonly defaultValue?:
				| { readonly value: number | RelocValue; readonly at: Token }
				| { readonly bytes: readonly number[] }
				| { readonly fill: number };
	  }
	| { readonly kind: "struct"; readonly layout: StructLayout }
);

export type StructField = StructFieldData & {
	readonly name: string;
	readonly offset: number;
	/** Members of the same inline union share an initializer selection. */
	readonly unionGroup?: number;
};

/**
 * A `.struct` or `.union`: its fields' offsets and the size of its storage.
 * The fields are its only own properties, as written: `.has`, `.json`, `.log` and the symbol file see them as an object's.
 */
export class StructType {
	readonly #name: string;
	readonly #size: number;
	readonly #fields: ReadonlyMap<string, StructField>;
	readonly #kind: "struct" | "union";

	constructor(name: string, fields: ReadonlyArray<StructField>, size: number, kind: "struct" | "union" = "struct") {
		this.#name = name;
		this.#size = size;
		this.#fields = new Map(fields.map((field) => [field.name, field]));
		this.#kind = kind;
		// A field named `__proto__` is a field too, not the object's prototype.
		for (const { name, offset } of fields) Object.defineProperty(this, name, { value: offset, enumerable: true });
	}

	/** Its name, as written after `.struct`. */
	static nameOf(struct: StructType): string {
		return struct.#name;
	}

	static kindOf(struct: StructType): "struct" | "union" {
		return struct.#kind;
	}

	/** How many bytes the layout occupies. */
	static sizeOf(struct: StructLayout): number {
		return struct instanceof StructArrayType ? struct.length * struct.element.#size : struct.#size;
	}

	/** The fields in declaration order. */
	static fieldsOf(struct: StructType): Iterable<StructField> {
		return struct.#fields.values();
	}

	/** The offset of `field`, as written: an error naming the struct's fields if it has none of that name. */
	static offsetOf(struct: StructType, field: string): number {
		return StructType.fieldOf(struct, field).offset;
	}

	/** The field named `field`, as written: an error naming the struct's fields if it has none of that name. */
	static fieldOf(struct: StructType, field: string): StructField {
		const found = struct.#fields.get(field);
		if (found) return found;
		const fields = [...struct.#fields.keys()];
		const list = fields.length ? `its fields are ${fields.join(", ")}` : "it has no field";
		throw new Error(`'${field}' is not a field of ${struct.#kind} ${struct.#name}: ${list}.`);
	}
}

export type StructLayout = StructType | StructArrayType;

/** An invalid array length must stop reservation sizing in pass one. */
export class StructArrayLengthError extends AsmError {
	constructor(message: string, at: Token) {
		super(message, { line: at.line, column: at.column });
	}
}

/** The layout of a fixed-length, contiguous array of structs. */
export class StructArrayType {
	constructor(
		readonly element: StructType,
		readonly length: number,
		at: Token,
	) {
		if (!Number.isSafeInteger(length) || length < 0 || !Number.isSafeInteger(StructType.sizeOf(this)))
			throw new StructArrayLengthError("Struct array length must be a non-negative whole number with a safe byte size.", at);
	}
}
