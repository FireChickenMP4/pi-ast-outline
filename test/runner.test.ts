import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
	AstGrepAbortError,
	AstGrepTimeoutError,
	AstGrepUnavailableError,
	extractDiagnostics,
	parseJsonLines,
	resetBinaryCache,
	resolveAstGrepBinary,
	runAstGrep,
} from "../src/runner.ts";

/** A stand-in ast-grep: answers the version probe, then blocks so the abort and timeout paths are observable. */
const FAKE_BINARY = `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "ast-grep 0.0.0"
  exit 0
fi
exec sleep 5
`;

async function withFakeBinary(run: (binary: string) => Promise<void>): Promise<void> {
	const dir = await mkdtemp(path.join(tmpdir(), "pi-ast-outline-bin-"));
	const binary = path.join(dir, "ast-grep");
	await writeFile(binary, FAKE_BINARY, "utf8");
	await chmod(binary, 0o755);
	const previous = process.env.AST_GREP_BIN;
	process.env.AST_GREP_BIN = binary;
	resetBinaryCache();
	try {
		await run(binary);
	} finally {
		if (previous === undefined) delete process.env.AST_GREP_BIN;
		else process.env.AST_GREP_BIN = previous;
		resetBinaryCache();
		await rm(dir, { recursive: true, force: true });
	}
}

test("the installed @ast-grep/cli resolves to a real binary", async () => {
	const binary = await resolveAstGrepBinary();
	assert.match(binary, /ast-grep(\.exe)?$/);
	const result = await runAstGrep(["--version"]);
	assert.match(result.stdout.trim(), /^ast-grep \d+\.\d+\.\d+$/);
	assert.equal(result.code, 0);
});

test("AST_GREP_BIN overrides discovery", async () => {
	await withFakeBinary(async binary => {
		assert.equal(await resolveAstGrepBinary(), binary);
	});
});

test("a bad AST_GREP_BIN fails loudly instead of silently using another binary", async () => {
	const previous = process.env.AST_GREP_BIN;
	process.env.AST_GREP_BIN = path.join(tmpdir(), "definitely-not-ast-grep");
	resetBinaryCache();
	try {
		await assert.rejects(
			() => resolveAstGrepBinary(),
			(error: unknown) =>
				error instanceof AstGrepUnavailableError && /AST_GREP_BIN=.* is not a runnable ast-grep/.test(error.message),
		);
	} finally {
		if (previous === undefined) delete process.env.AST_GREP_BIN;
		else process.env.AST_GREP_BIN = previous;
		resetBinaryCache();
	}
});

test("aborting the signal kills the child process", async () => {
	await withFakeBinary(async () => {
		const controller = new AbortController();
		const started = Date.now();
		const pending = runAstGrep(["outline", "."], { signal: controller.signal });
		setTimeout(() => controller.abort(), 30);
		await assert.rejects(pending, (error: unknown) => error instanceof AstGrepAbortError);
		assert.ok(Date.now() - started < 3000, "abort should not wait for the child to finish");
	});
});

test("the default timeout path surfaces as a timeout error", async () => {
	await withFakeBinary(async () => {
		await assert.rejects(
			() => runAstGrep(["outline", "."], { timeoutMs: 120 }),
			(error: unknown) => error instanceof AstGrepTimeoutError && /within 120ms/.test(error.message),
		);
	});
});

test("an already-aborted signal rejects without spawning", async () => {
	await assert.rejects(() => runAstGrep(["--version"], { signal: AbortSignal.abort() }), AstGrepAbortError);
});

test("parseJsonLines skips shim warnings and truncated tails", () => {
	const stdout = [
		"[warn] postinstall script did not run",
		'{"path":"a.ts","items":[]}',
		"",
		'{"path":"b.ts","items":[]}',
		'{"path":"c.ts"',
	].join("\n");
	assert.deepEqual(
		parseJsonLines<{ path: string }>(stdout).map(record => record.path),
		["a.ts", "b.ts"],
	);
});

test("extractDiagnostics keeps only diagnostic lines, dedupes, and caps the list", () => {
	const stderr = ["ERROR: a.ts: No such file or directory", "ERROR: a.ts: No such file or directory", "some noise", "Warning: pattern has an ERROR node"].join(
		"\n",
	);
	assert.deepEqual(extractDiagnostics(stderr), [
		"ERROR: a.ts: No such file or directory",
		"Warning: pattern has an ERROR node",
	]);

	const many = Array.from({ length: 30 }, (_, index) => `ERROR: file${index}.ts: boom`).join("\n");
	assert.equal(extractDiagnostics(many).length, 20);
});
