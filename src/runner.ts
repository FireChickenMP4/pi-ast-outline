import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";

/** One ast-grep invocation must stay well under a tool call's patience; 10s also covers cold page cache. */
export const DEFAULT_TIMEOUT_MS = 10_000;
/** `ast-grep --version` prints `ast-grep <major>.<minor>.<patch>`; anything else is a different tool. */
const VERSION_PATTERN = /^ast-grep (\d+\.\d+\.\d+)/;
const VERSION_PROBE_TIMEOUT_MS = 5_000;
/** A pathological pattern can match a whole repo; cap captured output so one call cannot exhaust memory. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
/** Diagnostics are advisory context, so a broken file with hundreds of errors must not bury the matches. */
export const DIAGNOSTIC_LIMIT = 20;

export class AstGrepError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AstGrepError";
	}
}

/** No usable binary on this machine: the message must tell the user how to fix it. */
export class AstGrepUnavailableError extends AstGrepError {
	constructor(message: string) {
		super(message);
		this.name = "AstGrepUnavailableError";
	}
}

export class AstGrepAbortError extends AstGrepError {
	constructor(message = "ast-grep call aborted") {
		super(message);
		this.name = "AstGrepAbortError";
	}
}

export class AstGrepTimeoutError extends AstGrepError {
	constructor(message: string) {
		super(message);
		this.name = "AstGrepTimeoutError";
	}
}

export class AstGrepRunError extends AstGrepError {
	readonly code: number;
	readonly stderr: string;

	constructor(message: string, code: number, stderr: string) {
		super(message);
		this.name = "AstGrepRunError";
		this.code = code;
		this.stderr = stderr;
	}
}

export interface AstGrepRunOptions {
	/** Directory the CLI resolves relative paths against. */
	cwd?: string;
	signal?: AbortSignal;
	timeoutMs?: number;
}

export interface AstGrepRunResult {
	stdout: string;
	stderr: string;
	/** ast-grep uses 0 = success, 1 = no match, 2 = usage error; callers must read `stderr` for 0-with-errors. */
	code: number;
}

interface SpawnResult {
	stdout: string;
	stderr: string;
	code: number;
}

let cachedBinary: Promise<string> | undefined;

/** Tests and `AST_GREP_BIN` changes need a fresh resolution. */
export function resetBinaryCache(): void {
	cachedBinary = undefined;
}

export function resolveAstGrepBinary(): Promise<string> {
	// A rejected lookup must not be cached: installing the binary later in the session has to work without a reload.
	cachedBinary ??= findBinary().catch((error: unknown) => {
		cachedBinary = undefined;
		throw error;
	});
	return cachedBinary;
}

export async function runAstGrep(
	args: readonly string[],
	options: AstGrepRunOptions = {},
): Promise<AstGrepRunResult> {
	const binary = await resolveAstGrepBinary();
	return spawnBinary(binary, args, options);
}

/**
 * Splits ast-grep's `--json=stream` output. Each line is one object; a warning printed by a shim binary or a
 * truncated trailing line is skipped instead of failing the whole call.
 */
export function parseJsonLines<T>(stdout: string): T[] {
	const records: T[] = [];
	for (const line of stdout.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.length === 0 || !trimmed.startsWith("{")) continue;
		try {
			records.push(JSON.parse(trimmed) as T);
		} catch {
			continue;
		}
	}
	return records;
}

/** ast-grep reports path and usage problems on stderr while still exiting 0; only these lines mean the call failed. */
const FATAL_DIAGNOSTIC = /^(error|ERROR):/;

export function hasFatalDiagnostic(diagnostics: readonly string[]): boolean {
	return diagnostics.some(diagnostic => FATAL_DIAGNOSTIC.test(diagnostic));
}

/**
 * ast-grep reports file-level problems on stderr and still exits 0, so callers merge these into the result
 * instead of throwing. Lines are capped to keep a broken repository from flooding the answer.
 */
export function extractDiagnostics(stderr: string, limit = DIAGNOSTIC_LIMIT): string[] {
	const lines = stderr
		.split("\n")
		.map(line => line.trim())
		.filter(line => line.length > 0)
		.filter(line => /^(error|ERROR|Warning|warn|Help):/.test(line));
	return [...new Set(lines)].slice(0, limit);
}

async function findBinary(): Promise<string> {
	// An explicit override is a deliberate configuration: falling back silently would run a different ast-grep
	// than the one the user pinned, so a bad override fails loudly instead.
	const override = process.env.AST_GREP_BIN?.trim();
	if (override) {
		if ((await isExecutable(override)) && (await probeBinary(override))) return override;
		throw new AstGrepUnavailableError(
			`AST_GREP_BIN=${override} is not a runnable ast-grep binary: point it at the CLI or unset it`,
		);
	}

	const failures: string[] = [];
	for (const candidate of binaryCandidates()) {
		if (!(await isExecutable(candidate))) continue;
		if (await probeBinary(candidate)) return candidate;
		failures.push(candidate);
	}
	const detail = failures.length > 0 ? ` (found but not ast-grep: ${failures.join(", ")})` : "";
	throw new AstGrepUnavailableError(
		`ast-grep binary not found${detail}: add "@ast-grep/cli" to the extension dependencies, ` +
			"install ast-grep on PATH, or point AST_GREP_BIN at the binary",
	);
}

function binaryCandidates(): string[] {
	const candidates: string[] = [];
	const binaryName = process.platform === "win32" ? "ast-grep.exe" : "ast-grep";
	const roots = requireRoots();
	for (const root of roots) {
		for (const packageName of platformPackageNames()) {
			const resolved = tryResolve(root, `${packageName}/${binaryName}`);
			if (resolved) candidates.push(resolved);
		}
	}
	// The `.bin` shim is a node wrapper: it costs ~20ms extra per call, so it stays a fallback.
	for (const root of roots) {
		const pkg = tryResolve(root, "@ast-grep/cli/package.json");
		if (!pkg) continue;
		const binDir = path.resolve(path.dirname(pkg), "..", "..", ".bin");
		candidates.push(path.join(binDir, binaryName));
	}

	candidates.push(...pathCandidates(binaryName));
	return [...new Set(candidates)];
}

function requireRoots(): string[] {
	const roots = [import.meta.url];
	const cwdRoot = path.join(process.cwd(), "noop.js");
	if (!roots.includes(cwdRoot)) roots.push(cwdRoot);
	return roots;
}

function tryResolve(root: string, specifier: string): string | undefined {
	try {
		return createRequire(root).resolve(specifier);
	} catch {
		return undefined;
	}
}

function platformPackageNames(): string[] {
	const { platform, arch } = process;
	if (platform === "win32") return [`@ast-grep/cli-win32-${arch}-msvc`];
	if (platform === "darwin") return [`@ast-grep/cli-darwin-${arch}`];
	const libcOrder = detectLibc() === "musl" ? ["musl", "gnu"] : ["gnu", "musl"];
	return libcOrder.map(libc => `@ast-grep/cli-${platform}-${arch}-${libc}`);
}

function detectLibc(): "gnu" | "musl" {
	try {
		const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
		return report?.header?.glibcVersionRuntime ? "gnu" : "musl";
	} catch {
		return "gnu";
	}
}

function pathCandidates(binaryName: string): string[] {
	const names = process.platform === "win32" ? [binaryName, "sg.exe"] : [binaryName, "sg"];
	const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
	return dirs.flatMap(dir => names.map(name => path.join(dir, name)));
}

async function isExecutable(candidate: string): Promise<boolean> {
	try {
		await access(candidate, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** `sg` is also the shadow-utils setgroups tool, so a binary only counts once it reports an ast-grep version. */
async function probeBinary(candidate: string): Promise<boolean> {
	try {
		const result = await spawnBinary(candidate, ["--version"], { timeoutMs: VERSION_PROBE_TIMEOUT_MS });
		return VERSION_PATTERN.test(result.stdout.trim());
	} catch {
		return false;
	}
}

function spawnBinary(binary: string, args: readonly string[], options: AstGrepRunOptions): Promise<SpawnResult> {
	const { cwd, signal, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
	return new Promise<SpawnResult>((resolve, reject) => {
		if (signal?.aborted) {
			reject(new AstGrepAbortError());
			return;
		}

		const child = spawn(binary, [...args], {
			cwd,
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, NO_COLOR: "1", CLICOLOR: "0" },
		});

		let stdout = "";
		let stderr = "";
		let settled = false;
		let overflowed = false;

		function cleanup(): void {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
		}

		function finish(error: Error | undefined, result?: SpawnResult): void {
			if (settled) return;
			settled = true;
			cleanup();
			if (error) reject(error);
			else resolve(result as SpawnResult);
		}

		function kill(): void {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
		}

		function onAbort(): void {
			kill();
			finish(new AstGrepAbortError());
		}

		const timer = setTimeout(() => {
			kill();
			finish(new AstGrepTimeoutError(`ast-grep did not finish within ${timeoutMs}ms`));
		}, timeoutMs);
		timer.unref();

		signal?.addEventListener("abort", onAbort, { once: true });

		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			if (stdout.length + chunk.length > MAX_OUTPUT_BYTES) {
				overflowed = true;
				kill();
				return;
			}
			stdout += chunk;
		});
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk: string) => {
			if (stderr.length < MAX_OUTPUT_BYTES) stderr += chunk;
		});
		child.on("error", error => {
			finish(new AstGrepError(`failed to run ast-grep (${binary}): ${error.message}`));
		});
		child.on("close", (code, exitSignal) => {
			if (overflowed) {
				finish(
					new AstGrepRunError(
						`ast-grep output exceeded ${MAX_OUTPUT_BYTES} bytes; narrow path or pattern`,
						code ?? 1,
						stderr,
					),
				);
				return;
			}
			if (exitSignal === "SIGKILL" && !settled && code === null) {
				finish(new AstGrepError(`ast-grep was killed (${exitSignal})`));
				return;
			}
			finish(undefined, { stdout, stderr, code: code ?? 1 });
		});
	});
}
