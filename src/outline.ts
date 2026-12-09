import { readFile } from "node:fs/promises";
import path from "node:path";
import { languageForPath, unsupportedLanguageMessage } from "./lang.ts";
import { parsePathSpecs, pathRuns, singleExistingFile, type PathSpecs } from "./paths.ts";
import { AstGrepRunError, extractDiagnostics, hasFatalDiagnostic, parseJsonLines, runAstGrep } from "./runner.ts";

/** One file's outline is cheap to read, but a generated file with thousands of symbols is not. */
export const MAX_ITEMS = 200;
/** Direct members explain where a class is implemented; the rest are one grep away. */
const MAX_MEMBERS = 8;
/** A single dense file must not consume the whole directory budget. */
const MAX_NAMES_PER_FILE = 24;

export interface OutlineEntry {
	symbolType: string;
	name: string;
	/** 1-based, inclusive. */
	startLine: number;
	endLine: number;
	isImport?: boolean;
	members?: OutlineEntry[];
}

export interface OutlineFile {
	path: string;
	language?: string;
	items: OutlineEntry[];
}

export interface OutlineOptions {
	path: string | readonly string[];
	lang?: string;
	signal?: AbortSignal;
	timeoutMs?: number;
	cwd?: string;
}

export interface RenderOutlineOptions {
	/** `file` prints ranges and members; `directory` prints one names line per file. */
	mode: "file" | "directory";
	label?: string;
	lineCount?: number;
}

interface RawOutlineEntry {
	role?: string;
	symbolType?: string;
	name?: string;
	range?: { start?: { line?: number }; end?: { line?: number } };
	astKind?: string;
	isImport?: boolean;
	isExported?: boolean;
	members?: RawOutlineEntry[];
}

interface RawOutlineFile {
	path?: string;
	language?: string;
	items?: RawOutlineEntry[];
}

export async function outline(options: OutlineOptions): Promise<string> {
	const specs = parsePathSpecs(options.path);
	const runs = pathRuns(specs);
	const single = runs.length === 1 ? await singleExistingFile(specs, options.cwd) : undefined;
	const singleFile = single !== undefined;

	const files: OutlineFile[] = [];
	for (const run of runs) {
		const result = await runAstGrep(outlineArgs(run, singleFile, options.lang), {
			cwd: options.cwd,
			signal: options.signal,
			timeoutMs: options.timeoutMs,
		});
		const diagnostics = extractDiagnostics(result.stderr);
		if (result.code >= 2 || hasFatalDiagnostic(diagnostics)) {
			throw new AstGrepRunError(
				`outline: ${diagnostics[0] ?? "ast-grep rejected the arguments"}`,
				result.code,
				result.stderr,
			);
		}
		files.push(...parseJsonLines<RawOutlineFile>(result.stdout).map(normalizeFile));
	}

	const deduped = dedupeFiles(files);
	if (deduped.length === 0) return emptyResult(specs, single !== undefined, options.lang !== undefined);

	const label = specs.paths.join(", ");
	const lineCount = single === undefined ? undefined : await countLines(path.resolve(options.cwd ?? process.cwd(), single));
	return renderOutline(deduped, { mode: singleFile ? "file" : "directory", label, lineCount });
}

function outlineArgs(specs: PathSpecs, singleFile: boolean, lang: string | undefined): string[] {
	return [
		"outline",
		"--json=stream",
		// Directory walks default to the exported surface (cheap repo map); one file keeps its full structure so
		// private helpers stay visible when the model already narrowed down to that file.
		singleFile ? "--items=structure" : "--items=auto",
		...specs.globs.flatMap(glob => ["--globs", glob]),
		...(lang ? [`--lang=${lang}`] : []),
		...specs.paths,
	];
}

/** Two entries can name the same file; the second copy would only repeat the same symbols. */
function dedupeFiles(files: readonly OutlineFile[]): OutlineFile[] {
	const seen = new Set<string>();
	return files.filter(file => {
		if (seen.has(file.path)) return false;
		seen.add(file.path);
		return true;
	});
}

/** Pure renderer: it owns the token budget and the 1-based ranges, so tests can pin the shape without the CLI. */
export function renderOutline(files: readonly OutlineFile[], options: RenderOutlineOptions): string {
	if (options.mode === "file") return renderFile(files, options);
	return renderDirectory(files, options);
}

function renderFile(files: readonly OutlineFile[], options: RenderOutlineOptions): string {
	const file = files[0]!;
	const items = file.items.filter(item => !item.isImport);
	const header = [
		options.label ?? file.path,
		file.language ?? "unknown",
		options.lineCount === undefined ? undefined : `${options.lineCount}L`,
		`${items.length} ${plural(items.length, "item", "items")}`,
	]
		.filter(part => part !== undefined)
		.join("  ");

	const lines = [header];
	if (items.length === 0) {
		lines.push("  no symbols found: file may be empty or unparsable");
		return lines.join("\n");
	}
	for (const item of items.slice(0, MAX_ITEMS)) lines.push(formatItem(item));
	if (items.length > MAX_ITEMS) {
		lines.push(`  ... ${items.length - MAX_ITEMS} more items; narrow path or use grep`);
	}
	return lines.join("\n");
}

function renderDirectory(files: readonly OutlineFile[], options: RenderOutlineOptions): string {
	const sorted = [...files].sort((left, right) => left.path.localeCompare(right.path));
	let totalItems = 0;
	let fileCount = 0;
	for (const file of sorted) {
		const items = file.items.filter(item => !item.isImport);
		if (items.length === 0) continue;
		fileCount++;
		totalItems += items.length;
	}

	const header = `${options.label ?? "."}  ${fileCount} ${plural(fileCount, "file", "files")}  ${totalItems} ${plural(totalItems, "item", "items")}`;
	if (totalItems === 0) return `${header}\n  no symbols found: directory may be empty or only hold unsupported languages`;

	const lines = [header];
	let budget = MAX_ITEMS;
	let shownItems = 0;
	let shownFiles = 0;
	for (const file of sorted) {
		const items = file.items.filter(item => !item.isImport);
		if (items.length === 0) continue;
		if (budget <= 0) break;
		const visible = items.slice(0, Math.min(MAX_NAMES_PER_FILE, budget));
		budget -= visible.length;
		shownItems += visible.length;
		shownFiles++;
		const groups = groupBySymbolType(visible);
		const hidden = items.length - visible.length;
		lines.push(`${file.path}  ${groups}${hidden > 0 ? `  +${hidden} more` : ""}`);
	}
	if (shownItems < totalItems) {
		const hiddenFiles = fileCount - shownFiles;
		lines.push(
			`  ... truncated at ${shownItems}/${totalItems} items${hiddenFiles > 0 ? ` (${hiddenFiles} files not shown)` : ""}; narrow path`,
		);
	}
	return lines.join("\n");
}

function groupBySymbolType(items: readonly OutlineEntry[]): string {
	const byType = new Map<string, string[]>();
	for (const item of items) {
		const names = byType.get(item.symbolType);
		if (names) names.push(item.name);
		else byType.set(item.symbolType, [item.name]);
	}
	return [...byType.entries()].map(([symbolType, names]) => `${symbolType}: ${names.join(", ")}`).join("; ");
}

function formatItem(item: OutlineEntry): string {
	const head = `${item.startLine}-${item.endLine}  ${item.symbolType} ${item.name}`;
	const members = item.members ?? [];
	if (members.length === 0) return head;
	const visible = members.slice(0, MAX_MEMBERS).map(
		member => `${member.startLine}-${member.endLine} ${member.symbolType} ${member.name}`,
	);
	const hidden = members.length - visible.length;
	return `${head}  { ${visible.join(", ")}${hidden > 0 ? `, +${hidden} more` : ""} }`;
}

function normalizeFile(raw: RawOutlineFile): OutlineFile {
	return {
		path: raw.path ?? "anonymous",
		language: raw.language,
		items: (raw.items ?? []).map(normalizeEntry),
	};
}

function normalizeEntry(raw: RawOutlineEntry): OutlineEntry {
	return {
		symbolType: raw.symbolType ?? raw.role ?? "symbol",
		name: raw.name ?? "(anonymous)",
		startLine: (raw.range?.start?.line ?? 0) + 1,
		endLine: (raw.range?.end?.line ?? raw.range?.start?.line ?? 0) + 1,
		isImport: raw.isImport,
		members: raw.members?.map(normalizeEntry),
	};
}

function plural(count: number, one: string, many: string): string {
	return count === 1 ? one : many;
}

async function countLines(target: string): Promise<number | undefined> {
	try {
		const text = await readFile(target, "utf8");
		if (text.length === 0) return 0;
		return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
	} catch {
		return undefined;
	}
}

/**
 * `hasLangOverride` matters: an explicit `lang` means the caller already told ast-grep how to read the file, so an
 * empty result is "nothing here", never "unsupported language" — that verdict is only safe when the extension is the
 * only thing that could have picked a parser.
 */
function emptyResult(specs: PathSpecs, singleFile: boolean, hasLangOverride: boolean): string {
	const firstPath = specs.paths[0] ?? ".";
	if (singleFile && !hasLangOverride && languageForPath(firstPath) === undefined) {
		return unsupportedLanguageMessage("outline", firstPath);
	}
	if (singleFile) return `outline: ${firstPath}: no symbols found (file may be empty or unparsable)`;
	return `outline: ${specs.paths.join(", ")}: no symbols found (directory may be empty or hold only unsupported languages)`;
}
