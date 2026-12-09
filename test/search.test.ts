import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { AstGrepError } from "../src/runner.ts";
import { astSearch } from "../src/search.ts";
import { fixture, makeTempProject } from "./support.ts";

test("ast_search prints grep-style file:line lines with collapsed captures", async () => {
	const text = await astSearch({ pat: "useState($$$ARGS)", path: fixture("sample.tsx") });
	const lines = text.split("\n");

	assert.match(lines[0]!, /sample\.tsx:9: \tconst \[value, setValue\] = useState\(initial\);$/);
	assert.equal(lines[1], "  meta: ARGS=[initial]");
});

test("multi-argument captures drop separator nodes", async () => {
	const project = await makeTempProject({ "call.ts": 'foo(0, "x0");\n' });
	try {
		const text = await astSearch({ pat: "foo($$$A)", path: path.join(project.dir, "call.ts") });
		assert.match(text, /^.*:1: foo\(0, "x0"\);$/m);
		assert.match(text, /meta: A=\[0, "x0"\]$/m);
	} finally {
		await project.dispose();
	}
});

test("multi-line matches keep continuation lines indented under the first line", async () => {
	const project = await makeTempProject({
		"multi.ts": "export function big(a: number) {\n  const t = a + 1;\n  return t;\n}\n",
	});
	try {
		const text = await astSearch({ pat: "function $N($$$P) { $$$B }", path: path.join(project.dir, "multi.ts") });
		const lines = text.split("\n");
		assert.match(lines[0]!, /multi\.ts:1: export function big\(a: number\) \{$/);
		// Continuation rows are indented, not repeated with a line number, so a multi-line body stays cheap.
		assert.ok(lines.slice(1, 3).every(line => line.startsWith("  ")), text);
		assert.match(text, /meta: B=\[const t = a \+ 1;, return t;\], N=big, P=\[a: number\]$/m);
	} finally {
		await project.dispose();
	}
});

test("no matches explains both causes instead of implying absence", async () => {
	const text = await astSearch({ pat: "nope($$$)", path: fixture("sample.tsx") });
	assert.match(text, /^No matches found$/m);
	assert.match(text, /ast-grep exits 1 for both an empty result and a pattern it cannot parse/);
});

test("skip pages through matches and says how many it dropped", async () => {
	const text = await astSearch({ pat: "$F($$$ARGS)", path: fixture("sample.py"), skip: 6 });
	const lines = text.split("\n");
	assert.match(text, /sample\.py:37: /);
	assert.equal(lines.at(-1), "[skipped 6 earlier matches]");
});

test("skip past the last match reports the total", async () => {
	const text = await astSearch({ pat: "$F($$$ARGS)", path: fixture("sample.py"), skip: 99 });
	assert.equal(text, "No matches left after skip=99; 8 matches in total");
});

test("the hard-coded 50 match limit pages instead of truncating silently", async () => {
	const calls = Array.from({ length: 60 }, (_, index) => `foo(${index}, "x${index}");`).join("\n");
	const project = await makeTempProject({ "many.ts": `${calls}\n` });
	try {
		const text = await astSearch({ pat: "foo($$$A)", path: path.join(project.dir, "many.ts") });
		// Count match lines only: every match is followed by a `meta:` row that also contains a colon.
		assert.equal(text.split("\n").filter(line => /many\.ts:\d+:/.test(line)).length, 50);
		assert.match(text, /^\[Result limit reached; narrow path or skip=50 for the next page\]$/m);
		assert.ok(text.length < 4000, `50 matches grew to ${text.length} chars`);
	} finally {
		await project.dispose();
	}
});

test("glob paths and semicolon lists both resolve", async () => {
	const globbed = await astSearch({ pat: "open($$$A)", path: `${fixture("")}/*.py` });
	assert.match(globbed, /sample\.py:28: /);

	const listed = await astSearch({
		pat: "load_rules($$$A)",
		path: `${fixture("sample.py")};${fixture("sample.go")}`,
	});
	assert.match(listed, /sample\.py:36: /);
	assert.doesNotMatch(listed, /sample\.go:/);
});

test("a single file in an unsupported language names the fallback instead of reporting no matches", async () => {
	const text = await astSearch({ pat: "plain", path: fixture("notes.txt") });
	assert.equal(
		text,
		`ast_search: unsupported language for ${fixture("notes.txt")} (.txt) -> use grep`,
	);
});

test("a mixed glob and plain path stay scoped to their own base", async () => {
	// `--globs` applies to every positional path, so `*.ts; sample.py` must run as two scoped searches.
	const globOnly = await astSearch({ pat: "$F($$$A)", path: `${fixture("")}/*.rs;${fixture("sample.py")}` });
	assert.match(globOnly, /sample\.py:/);
	assert.match(globOnly, /sample\.rs:/);
});

test("an unsupported language is surfaced from the CLI instead of returning no matches", async () => {
	await assert.rejects(
		() => astSearch({ pat: "x", path: fixture("sample.py"), lang: "nope" }),
		(error: unknown) => error instanceof AstGrepError && /not supported/.test(error.message),
	);
});

test("a missing path fails loudly", async () => {
	await assert.rejects(
		() => astSearch({ pat: "x", path: fixture("missing-dir") }),
		(error: unknown) => error instanceof AstGrepError && /No such file or directory/.test(error.message),
	);
});

test("empty patterns and negative skips are rejected before spawning", async () => {
	await assert.rejects(() => astSearch({ pat: "   " }), /`pat` must be a non-empty pattern/);
	await assert.rejects(() => astSearch({ pat: "x", skip: -1 }), /skip must be a non-negative number/);
});

test("ast_search honours an already-aborted signal", async () => {
	await assert.rejects(
		() => astSearch({ pat: "foo($$$)", path: fixture("sample.ts"), signal: AbortSignal.abort() }),
		/aborted/,
	);
});

test("gitignored trees are not searched", async () => {
	const project = await makeTempProject({
		"src/keep.ts": "call(1);\n",
		"dist/skip.ts": "call(2);\n",
		".gitignore": "dist/\n",
	});
	try {
		await mkdir(path.join(project.dir, ".git"), { recursive: true });
		const text = await astSearch({ pat: "call($$$A)", path: project.dir });
		assert.match(text, /keep\.ts:1: /);
		assert.doesNotMatch(text, /skip\.ts/);
	} finally {
		await project.dispose();
	}
});
