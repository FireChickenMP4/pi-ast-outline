import { languageForPath, unsupportedLanguageMessage } from "./lang.ts";
import { parsePathSpecs, pathRuns, singleExistingFile, type PathSpecs } from "./paths.ts";
import {
	AstGrepError,
	AstGrepRunError,
	extractDiagnostics,
	hasFatalDiagnostic,
	parseJsonLines,
	runAstGrep,
} from "./runner.ts";

/** Fixed in code: a structural query that returns more than this is a scoping bug, not a bigger answer. */
export const DEFAULT_AST_LIMIT = 50;
/** A minified line can be megabytes; the match itself is already visible at its start. */
const MAX_LINE_LENGTH = 240;
/** `$$$ARGS` capture lists commas and parens as nodes; only the first few bindings change the model's decision. */
const MAX_CAPTURE_ITEMS = 5;
const CAPTURE_NOISE = /^[,;(){}[\]]+$/;

export interface AstSearchOptions {
	pat: string;
	path?: string | readonly string[];
	lang?: string;
	skip?: number;
	signal?: AbortSignal;
	timeoutMs?: number;
	cwd?: string;
}

interface CliPosition {
	line?: number;
	column?: number;
}

interface CliCapture {
	text?: string;
}

interface CliMatch {
	text?: string;
	file?: string;
	lines?: string;
	language?: string;
	range?: { start?: CliPosition; end?: CliPosition };
	metaVariables?: {
		single?: Record<string, CliCapture>;
		multi?: Record<string, CliCapture[]>;
		transformed?: Record<string, string>;
	};
}

export async function astSearch(options: AstSearchOptions): Promise<string> {
	const pattern = options.pat.trim();
	if (pattern.length === 0) throw new AstGrepError("ast_search: `pat` must be a non-empty pattern");

	const skip = Math.floor(options.skip ?? 0);
	if (!Number.isFinite(skip) || skip < 0) throw new AstGrepError("ast_search: skip must be a non-negative number");

	const specs = parsePathSpecs(options.path);
	const matches: CliMatch[] = [];
	const diagnostics: string[] = [];
	for (const run of pathRuns(specs)) {
		const result = await runAstGrep(searchArgs(run, pattern, options.lang), {
			cwd: options.cwd,
			signal: options.signal,
			timeoutMs: options.timeoutMs,
		});
		const runDiagnostics = extractDiagnostics(result.stderr);
		if (result.code >= 2 || hasFatalDiagnostic(runDiagnostics)) {
			throw new AstGrepRunError(
				`ast_search: ${runDiagnostics[0] ?? "ast-grep rejected the arguments"}`,
				result.code,
				result.stderr,
			);
		}
		diagnostics.push(...runDiagnostics);
		matches.push(...parseJsonLines<CliMatch>(result.stdout).filter(match => typeof match.file === "string"));
	}

	const unique = dedupeMatches(matches).sort(compareMatches);
	if (unique.length === 0) {
		// A language ast-grep cannot parse yields the same silent exit 1 as a pattern that matched nothing, so the
		// single-file case has to be classified before the generic no-match wording misleads the model.
		const single = await singleExistingFile(specs, options.cwd);
		if (single !== undefined && options.lang === undefined && languageForPath(single) === undefined) {
			return unsupportedLanguageMessage("ast_search", single);
		}
		return [
			"No matches found",
			"note: ast-grep exits 1 for both an empty result and a pattern it cannot parse; check the pattern shape before concluding absence",
		].join("\n");
	}

	const paged = unique.slice(skip);
	const visible = paged.slice(0, DEFAULT_AST_LIMIT);
	if (paged.length === 0) {
		return `No matches left after skip=${skip}; ${unique.length} matches in total`;
	}

	const notices: string[] = [];
	if (skip > 0) notices.push(`skipped ${Math.min(skip, unique.length)} earlier matches`);
	if (paged.length > visible.length) {
		notices.push(`Result limit reached; narrow path or skip=${skip + visible.length} for the next page`);
	}

	const lines: string[] = [];
	for (const match of visible) lines.push(...formatMatch(match));
	if (notices.length > 0) lines.push("", `[${notices.join(". ")}]`);
	// Warnings and pattern hints are additive context: an ERROR line already failed the call above.
	for (const diagnostic of diagnostics) lines.push(`note: ${diagnostic}`);
	return lines.join("\n");
}

function searchArgs(specs: PathSpecs, pattern: string, lang: string | undefined): string[] {
	return [
		"run",
		"-p",
		pattern,
		"--json=stream",
		...specs.globs.flatMap(glob => ["--globs", glob]),
		...(lang ? [`--lang=${lang}`] : []),
		...specs.paths,
	];
}

/** Overlapping entries (`src; src/a.ts`) can return the same match twice; the line and text identify it. */
function dedupeMatches(matches: readonly CliMatch[]): CliMatch[] {
	const seen = new Set<string>();
	return matches.filter(match => {
		const key = `${match.file}\u0000${match.range?.start?.line ?? 0}\u0000${match.text ?? ""}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

function compareMatches(left: CliMatch, right: CliMatch): number {
	return (
		(left.file ?? "").localeCompare(right.file ?? "") ||
		(left.range?.start?.line ?? 0) - (right.range?.start?.line ?? 0) ||
		(left.range?.start?.column ?? 0) - (right.range?.start?.column ?? 0)
	);
}

function formatMatch(match: CliMatch): string[] {
	const file = match.file ?? "anonymous";
	const line = (match.range?.start?.line ?? 0) + 1;
	const source = (match.lines ?? match.text ?? "").split("\n").map(trimLineEnd);
	const out = [`${file}:${line}: ${truncate(source[0] ?? "")}`];
	for (const continuation of source.slice(1)) out.push(`  ${truncate(continuation)}`);
	const meta = formatCaptures(match.metaVariables);
	if (meta.length > 0) out.push(truncate(`  meta: ${meta}`));
	return out;
}

function formatCaptures(meta: CliMatch["metaVariables"]): string {
	if (!meta) return "";
	// Sorted so the meta line is stable across runs: capture order varies with the pattern and would otherwise
	// make two identical searches print differently.
	const parts: Array<[string, string]> = [];
	for (const [name, capture] of Object.entries(meta.single ?? {})) {
		const text = collapse(capture.text);
		if (text.length > 0) parts.push([name, text]);
	}
	for (const [name, captures] of Object.entries(meta.multi ?? {})) {
		const texts = captures
			.map(capture => collapse(capture.text))
			.filter(text => text.length > 0 && !CAPTURE_NOISE.test(text));
		if (texts.length === 0) continue;
		const shown = texts.slice(0, MAX_CAPTURE_ITEMS);
		const hidden = texts.length - shown.length;
		parts.push([name, `[${shown.join(", ")}${hidden > 0 ? `, +${hidden}` : ""}]`]);
	}
	for (const [name, value] of Object.entries(meta.transformed ?? {})) {
		const text = collapse(value);
		if (text.length > 0) parts.push([name, text]);
	}
	return parts
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([name, text]) => `${name}=${text}`)
		.join(", ");
}

function collapse(value: string | undefined): string {
	return (value ?? "").replace(/\s+/g, " ").trim();
}

function trimLineEnd(value: string): string {
	return value.replace(/[ \t\r]+$/, "");
}

function truncate(value: string): string {
	return value.length > MAX_LINE_LENGTH ? `${value.slice(0, MAX_LINE_LENGTH)}...` : value;
}
