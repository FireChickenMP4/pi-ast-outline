import { stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { isGlobLike } from "./lang.ts";

/** One entry of the `path` argument, already split into a base path and an optional glob. */
export interface PathGroup {
	path: string;
	glob?: string;
}

export interface PathSpecs {
	/** Positional paths handed to ast-grep; globs never appear here. */
	paths: string[];
	/** Patterns handed to `--globs`, which is the only way ast-grep expands them. */
	globs: string[];
	/** Per-entry pairing. More than one group means one CLI run per group; `pathRuns` does that split. */
	groups: PathGroup[];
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

	const groups: PathGroup[] = [];
	for (const entry of entries) {
		if (!isGlobLike(entry)) {
			groups.push({ path: entry });
			continue;
		}
		const split = splitGlob(entry);
		groups.push({ path: split.base, glob: split.glob });
	}
	return withGroups(dedupeGroups(groups));
}

/**
 * Splits a request whose entries cannot share one CLI call.
 *
 * `--globs` filters every positional path, so `src/*.ts; lib/foo.py` would silently drop `lib/foo.py`. One run per
 * entry keeps each pattern scoped to its own base; a single-entry request still costs exactly one spawn.
 */
export function pathRuns(specs: PathSpecs): PathSpecs[] {
	if (specs.groups.length <= 1) return [specs];
	return specs.groups.map(group =>
		withGroups([
			group,
		]),
	);
}

/** The one existing file named by `specs`, when the request is exactly one plain (non-glob) path. */
export async function singleExistingFile(specs: PathSpecs, cwd?: string): Promise<string | undefined> {
	if (specs.globs.length > 0 || specs.paths.length !== 1) return undefined;
	const requested = specs.paths[0]!;
	try {
		const target = path.resolve(cwd ?? process.cwd(), requested);
		return (await stat(target)).isFile() ? requested : undefined;
	} catch {
		return undefined;
	}
}

function withGroups(groups: PathGroup[]): PathSpecs {
	return {
		groups,
		paths: [...new Set(groups.map(group => group.path))],
		globs: [...new Set(groups.flatMap(group => (group.glob === undefined ? [] : [group.glob])))],
	};
}

function dedupeGroups(groups: readonly PathGroup[]): PathGroup[] {
	const seen = new Set<string>();
	const unique: PathGroup[] = [];
	for (const group of groups) {
		const key = `${group.path}\u0000${group.glob ?? ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		unique.push(group);
	}
	return unique;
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
