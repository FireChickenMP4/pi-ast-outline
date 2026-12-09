import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { outline } from "../src/outline.ts";
import { AstGrepError } from "../src/runner.ts";
import { fixture, makeTempProject, manyFunctions } from "./support.ts";

test("single file outline prints 1-based ranges and direct members", async () => {
	const text = await outline({ path: fixture("sample.ts") });
	const lines = text.split("\n");

	assert.match(lines[0]!, /sample\.ts {2}TypeScript {2}49L {2}8 items$/);
	assert.ok(lines.includes("11-14  function parseRule"), text);
	assert.ok(
		lines.includes(
			"16-30  class RuleSet  { 17-17 field rules, 19-21 method add, 23-25 method get, 27-29 method size }",
		),
		text,
	);
	// Every item line starts with a range, so a follow-up read can use offset/limit directly.
	for (const line of lines.slice(1)) assert.match(line, /^\d+-\d+ {2}\w+ \S/);
});

test("outline covers python, go, rust and tsx fixtures", async () => {
	const candidates: Array<[string, string, string]> = [
		["sample.py", "Python", "class Rule"],
		["sample.go", "Go", "function loadRules"],
		["sample.rs", "Rust", "struct Rule"],
		["sample.tsx", "Tsx", "function Panel"],
	];
	for (const [name, language, needle] of candidates) {
		const text = await outline({ path: fixture(name) });
		assert.match(text.split("\n")[0]!, new RegExp(` {2}${language} {2}\\d+L {2}\\d+ items$`), name);
		assert.ok(text.includes(needle), `${name} should list ${needle}:\n${text}`);
	}
});

test("member digests are capped so one dense class cannot dominate the output", async () => {
	const methods = Array.from({ length: 12 }, (_, index) => `\tm${index}(): number { return ${index}; }`).join("\n");
	const project = await makeTempProject({ "dense.ts": `export class Dense {\n${methods}\n}\n` });
	try {
		const text = await outline({ path: path.join(project.dir, "dense.ts") });
		assert.match(text, /class Dense {2}\{/);
		assert.match(text, /, \+4 more \}/);
	} finally {
		await project.dispose();
	}
});

test("directory outline degrades to one names line per file, sorted by path", async () => {
	const text = await outline({ path: fixture("") });
	const lines = text.split("\n");

	assert.match(lines[0]!, /^.* {2}\d+ files {2}\d+ items$/, text);
	const fileLines = lines.slice(1).filter(line => !line.startsWith(" "));
	const paths = fileLines.map(line => line.split("  ")[0]!);
	assert.deepEqual(paths, [...paths].sort((left, right) => left.localeCompare(right)), text);
	for (const line of fileLines) assert.match(line, /^.+ {2}\w+: /, line);
	// Directory mode walks the exported surface only; `sample.ts` keeps just its exported constant here.
	const tsLine = fileLines.find(line => line.includes("sample.ts"))!;
	assert.match(tsLine, /interface: Rule, LoadOptions; function: parseRule; class: RuleSet/, tsLine);
	assert.doesNotMatch(tsLine, /DEFAULT_TIMEOUT/, tsLine);
});

test("directory mode hides private symbols that the single-file mode keeps", async () => {
	const project = await makeTempProject({
		"mod.ts": "export function visible() {}\nfunction hidden() {}\n",
	});
	try {
		const fileText = await outline({ path: path.join(project.dir, "mod.ts") });
		assert.ok(fileText.includes("hidden") && fileText.includes("visible"), fileText);

		const dirText = await outline({ path: project.dir });
		assert.ok(dirText.includes("visible"), dirText);
		assert.ok(!dirText.includes("hidden"), dirText);
	} finally {
		await project.dispose();
	}
});

test("directory outline truncates at the item budget", async () => {
	const files: Record<string, string> = {};
	for (let index = 0; index < 12; index += 1) files[`mod${index}.ts`] = manyFunctions(30, `f${index}_`);
	const project = await makeTempProject(files);
	try {
		const text = await outline({ path: project.dir });
		assert.match(text, /12 files {2}360 items/);
		assert.match(text, /truncated at 200\/360 items \(3 files not shown\); narrow path/);
		assert.ok(text.split("\n").length <= 13, text);
		assert.ok(text.length < 4000, `directory outline grew to ${text.length} chars`);
	} finally {
		await project.dispose();
	}
});

test("single file outline truncates at the item budget", async () => {
	const project = await makeTempProject({ "big.ts": manyFunctions(260) });
	try {
		const text = await outline({ path: path.join(project.dir, "big.ts") });
		assert.match(text, /260 items$/m);
		assert.match(text, /\.\.\. 60 more items; narrow path or use grep/);
	} finally {
		await project.dispose();
	}
});

test("unsupported extensions degrade to a single actionable sentence", async () => {
	const text = await outline({ path: fixture("notes.txt") });
	assert.equal(
		text,
		`outline: unsupported language for ${fixture("notes.txt")} (.txt) -> use read or grep`,
	);
});

test("empty and unparsable files report no symbols instead of failing", async () => {
	for (const name of ["empty.ts", "broken.ts"]) {
		const text = await outline({ path: fixture(name) });
		assert.match(text, /no symbols found/, `${name}: ${text}`);
	}
});

test("a missing path surfaces the CLI diagnostic as an error", async () => {
	await assert.rejects(
		() => outline({ path: fixture("does-not-exist.ts") }),
		(error: unknown) => error instanceof AstGrepError && /No such file or directory/.test(error.message),
	);
});

test("an explicit lang turns an empty unknown-extension file into no symbols, not unsupported", async () => {
	const project = await makeTempProject({ "snippet.inc": "" });
	try {
		const target = path.join(project.dir, "snippet.inc");
		const withoutLang = await outline({ path: target });
		assert.match(withoutLang, /unsupported language/);

		const withLang = await outline({ path: target, lang: "cpp" });
		assert.match(withLang, /no symbols found/, withLang);
		assert.doesNotMatch(withLang, /unsupported language/, withLang);
	} finally {
		await project.dispose();
	}
});

test("a mixed glob and plain path stay scoped to their own base", async () => {
	const text = await outline({ path: `${fixture("")}/*.go;${fixture("sample.py")}` });
	assert.ok(text.includes("sample.go"), text);
	assert.ok(text.includes("sample.py"), text);
});

test("lang overrides the extension inference", async () => {
	const text = await outline({ path: fixture("ambiguous.h"), lang: "cpp" });
	assert.match(text.split("\n")[0]!, / {2}Cpp {2}/);
	assert.ok(text.includes("struct Point"), text);
});

test("glob paths and semicolon lists both resolve", async () => {
	const globbed = await outline({ path: `${fixture("")}/*.py` });
	assert.match(globbed, /1 file {2}5 items/);
	assert.ok(globbed.includes("sample.py"), globbed);

	const listed = await outline({ path: `${fixture("sample.py")};${fixture("sample.go")}` });
	assert.match(listed, /2 files {2}14 items/);
	assert.ok(listed.includes("sample.py") && listed.includes("sample.go"), listed);
});

test("single file outline stays inside its token budget", async () => {
	const text = await outline({ path: fixture("sample.ts") });
	assert.ok(text.length < 700, `single file outline grew to ${text.length} chars`);
});

test("outline honours an already-aborted signal", async () => {
	await assert.rejects(
		() => outline({ path: fixture("sample.ts"), signal: AbortSignal.abort() }),
		/aborted/,
	);
});

test("nested directories are walked the same way as the ast-grep CLI", async () => {
	const project = await makeTempProject({
		"src/a.ts": "export function alpha() {}\n",
		"src/deep/b.ts": "export function beta() {}\n",
		"ignored/c.ts": "export function gamma() {}\n",
		".gitignore": "ignored/\n",
	});
	try {
		await mkdir(path.join(project.dir, ".git"), { recursive: true });
		const text = await outline({ path: project.dir });
		assert.ok(text.includes("alpha") && text.includes("beta"), text);
		assert.ok(!text.includes("gamma"), `.gitignore was not respected:\n${text}`);
	} finally {
		await project.dispose();
	}
});
