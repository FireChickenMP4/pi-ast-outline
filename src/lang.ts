/**
 * Language metadata shared by both tools.
 *
 * The ast-grep CLI infers languages from file extensions itself, so this table is not a gate: it mirrors the CLI's
 * built-in table (https://ast-grep.github.io/reference/languages) and exists to label outlines, to explain a
 * degradation, and to keep the wording stable when a language is unrecognised. Anything outside this map is a
 * language ast-grep 0.5x cannot parse, which is what lets both tools degrade in one sentence.
 */
const EXTENSION_LANGUAGES: Readonly<Record<string, string>> = {
	bash: "Bash",
	bats: "Bash",
	bzl: "Python",
	c: "C",
	cc: "Cpp",
	cjs: "JavaScript",
	cpp: "Cpp",
	cs: "CSharp",
	css: "Css",
	cts: "TypeScript",
	cu: "Cpp",
	cxx: "Cpp",
	ex: "Elixir",
	exs: "Elixir",
	gemspec: "Ruby",
	go: "Go",
	h: "C",
	hh: "Cpp",
	hpp: "Cpp",
	hs: "Haskell",
	htm: "Html",
	html: "Html",
	ino: "Cpp",
	java: "Java",
	js: "JavaScript",
	json: "Json",
	jsx: "JavaScript",
	kt: "Kotlin",
	ktm: "Kotlin",
	kts: "Kotlin",
	lua: "Lua",
	md: "Markdown",
	markdown: "Markdown",
	mjs: "JavaScript",
	mts: "TypeScript",
	nix: "Nix",
	php: "Php",
	py: "Python",
	py3: "Python",
	pyi: "Python",
	rb: "Ruby",
	rbw: "Ruby",
	rs: "Rust",
	sbt: "Scala",
	sc: "Scala",
	scala: "Scala",
	sh: "Bash",
	sol: "Solidity",
	swift: "Swift",
	ts: "TypeScript",
	tsx: "Tsx",
	xhtml: "Html",
	yml: "Yaml",
	yaml: "Yaml",
	zig: "Zig",
	zsh: "Bash",
};

/** Files ast-grep walks but that carry no symbols worth outlining. */
const NOISE_EXTENSIONS = new Set(["map", "snap"]);

export type ToolName = "outline" | "ast_search";

export function extensionOf(filePath: string): string {
	const base = filePath.split(/[\\/]/).pop() ?? filePath;
	const dot = base.lastIndexOf(".");
	return dot <= 0 ? "" : base.slice(dot + 1).toLowerCase();
}

export function languageForPath(filePath: string): string | undefined {
	const extension = extensionOf(filePath);
	if (!extension) return undefined;
	if (NOISE_EXTENSIONS.has(extension)) return undefined;
	return EXTENSION_LANGUAGES[extension];
}

/** Glob magic that ast-grep only understands through `--globs`, never as a positional path. */
export function isGlobLike(value: string): boolean {
	return /[*?[\]{}]/.test(value);
}

/**
 * One stable sentence for every "ast-grep cannot read this language" exit, so the model learns a single shape
 * and switches tools instead of retrying with the same file.
 */
export function unsupportedLanguageMessage(tool: ToolName, filePath: string): string {
	const extension = extensionOf(filePath);
	const label = extension ? ` (.${extension})` : "";
	const fallback = tool === "outline" ? "read or grep" : "grep";
	return `${tool}: unsupported language for ${filePath}${label} -> use ${fallback}`;
}
