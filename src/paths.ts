import { isGlobLike } from "./lang.ts";

export interface PathSpecs {
	/** Positional paths handed to ast-grep; globs never appear here. */
	paths: string[];
	/** Patterns handed to `--globs`, which is the only way ast-grep expands them. */
	globs: string[];
}

/**
 * Normalises a `path` argument into positional paths plus `--globs` patterns.
 *
 * Models copy paths from other tools, so a leading `@` is stripped and `;`-separated lists are split the same way
 * the built-in `grep` accepts a single path. A glob is split at its first magic segment because ast-grep resolves
 * positional arguments literally and errors on a pattern that matches no existing file.
 */
export function parsePathSpecs(input: string | readonly string[] | undefined, fallback = "."): PathSpecs {
	const entries = (Array.isArray(input) ? input : input === undefined ? [] : [input as string])
		.flatMap(entry => entry.split(";"))
		.map(entry => entry.trim().replace(/^@/, ""))
		.filter(entry => entry.length > 0);

	if (entries.length === 0) entries.push(fallback);

	const paths: string[] = [];
	const globs: string[] = [];
	for (const entry of entries) {
		if (!isGlobLike(entry)) {
			paths.push(entry);
			continue;
		}
		const split = splitGlob(entry);
		paths.push(split.base);
		globs.push(split.glob);
	}
	return { paths: [...new Set(paths)], globs: [...new Set(globs)] };
}

function splitGlob(entry: string): { base: string; glob: string } {
	const segments = entry.split("/");
	const magicIndex = segments.findIndex(segment => isGlobLike(segment));
	if (magicIndex === -1) return { base: entry, glob: entry };
	const base = segments.slice(0, magicIndex).join("/");
	return {
		base: base.length > 0 ? base : ".",
		glob: segments.slice(magicIndex).join("/"),
	};
}
