import assert from "node:assert/strict";
import test from "node:test";
import { extensionOf, isGlobLike, languageForPath, unsupportedLanguageMessage } from "../src/lang.ts";
import { parsePathSpecs, pathRuns } from "../src/paths.ts";

test("extensionOf reads the last dot segment, case-insensitively", () => {
	assert.equal(extensionOf("src/a/b.ts"), "ts");
	assert.equal(extensionOf("Main.PY"), "py");
	assert.equal(extensionOf(".gitignore"), "");
	assert.equal(extensionOf("no-extension"), "");
});

test("languageForPath maps the languages we advertise", () => {
	assert.equal(languageForPath("a.ts"), "TypeScript");
	assert.equal(languageForPath("a.tsx"), "Tsx");
	assert.equal(languageForPath("a.py"), "Python");
	assert.equal(languageForPath("a.go"), "Go");
	assert.equal(languageForPath("a.rs"), "Rust");
	assert.equal(languageForPath("a.cpp"), "Cpp");
	assert.equal(languageForPath("a.xyz"), undefined);
	assert.equal(languageForPath(".gitignore"), undefined);
});

test("unsupportedLanguageMessage stays one sentence per tool", () => {
	assert.equal(
		unsupportedLanguageMessage("outline", "notes.txt"),
		"outline: unsupported language for notes.txt (.txt) -> use read or grep",
	);
	assert.equal(
		unsupportedLanguageMessage("ast_search", "notes.txt"),
		"ast_search: unsupported language for notes.txt (.txt) -> use grep",
	);
});

test("isGlobLike only fires on real glob magic", () => {
	assert.equal(isGlobLike("src/**/*.ts"), true);
	assert.equal(isGlobLike("src/a.ts"), false);
	assert.equal(isGlobLike("src/[ab].ts"), true);
});

test("parsePathSpecs defaults to the current directory", () => {
	assert.deepEqual(parsePathSpecs(undefined), { paths: ["."], globs: [], groups: [{ path: "." }] });
	assert.deepEqual(parsePathSpecs("   "), { paths: ["."], globs: [], groups: [{ path: "." }] });
});

test("parsePathSpecs splits semicolon lists and strips a leading @", () => {
	const specs = parsePathSpecs("@src; tests;src");
	assert.deepEqual(specs.paths, ["src", "tests"]);
	assert.deepEqual(specs.globs, []);
	assert.deepEqual(specs.groups, [{ path: "src" }, { path: "tests" }]);
});

test("parsePathSpecs keeps each glob with the base it belongs to", () => {
	assert.deepEqual(parsePathSpecs("src/**/*.ts").groups, [{ path: "src", glob: "**/*.ts" }]);
	assert.deepEqual(parsePathSpecs("*.ts").groups, [{ path: ".", glob: "*.ts" }]);
	assert.deepEqual(parsePathSpecs("src/a/*.ts;lib").groups, [
		{ path: "src/a", glob: "*.ts" },
		{ path: "lib" },
	]);
});

test("pathRuns splits a mixed request so a glob cannot filter a plain path", () => {
	const mixed = parsePathSpecs("src/*.ts;lib/foo.py");
	assert.deepEqual(pathRuns(mixed), [
		{ paths: ["src"], globs: ["*.ts"], groups: [{ path: "src", glob: "*.ts" }] },
		{ paths: ["lib/foo.py"], globs: [], groups: [{ path: "lib/foo.py" }] },
	]);
});

test("pathRuns keeps a single-entry request in one spawn", () => {
	const single = parsePathSpecs("src/**/*.ts");
	assert.deepEqual(pathRuns(single), [single]);
});
