import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export const FIXTURES = path.join(import.meta.dirname, "fixtures");

export function fixture(name: string): string {
	return path.join(FIXTURES, name);
}

export interface TempProject {
	dir: string;
	dispose: () => Promise<void>;
}

/** Scratch trees live in the OS temp dir so a failing assertion never leaves artefacts inside the repository. */
export async function makeTempProject(files: Readonly<Record<string, string>>): Promise<TempProject> {
	const dir = await mkdtemp(path.join(tmpdir(), "pi-ast-outline-"));
	for (const [name, content] of Object.entries(files)) {
		const target = path.join(dir, name);
		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, content, "utf8");
	}
	return { dir, dispose: () => rm(dir, { recursive: true, force: true }) };
}

/** Builds `count` one-symbol declarations, used to pin the truncation budgets. */
export function manyFunctions(count: number, prefix = "fn"): string {
	return Array.from({ length: count }, (_, index) => `export function ${prefix}${index}() { return ${index}; }`).join("\n");
}
