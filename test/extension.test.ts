import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import piAstOutline, { astSearchSchema, astSearchTool, outlineSchema, outlineTool } from "../src/extension.ts";
import { resetBinaryCache } from "../src/runner.ts";
import { fixture, makeTempProject } from "./support.ts";

interface Registered {
	tools: ToolDefinition<never>[];
}

function fakeHost(): { pi: ExtensionAPI; registered: Registered } {
	const registered: Registered = { tools: [] };
	const pi = {
		registerTool: (tool: unknown) => registered.tools.push(tool as ToolDefinition<never>),
	} as unknown as ExtensionAPI;
	return { pi, registered };
}

const context = (cwd: string): ExtensionToolContext => ({ cwd }) as unknown as ExtensionToolContext;

async function call(tool: typeof outlineTool, params: unknown, cwd: string, signal?: AbortSignal): Promise<string> {
	const result = await (tool as ToolDefinition<never>).execute("call-1", params as never, signal, undefined, context(cwd));
	const block = result.content[0]!;
	return block.type === "text" ? block.text : "";
}

async function callWithFlag(tool: typeof outlineTool, params: unknown, cwd: string): Promise<{ text: string; isError: boolean }> {
	const result = await (tool as ToolDefinition<never>).execute("call-1", params as never, undefined, undefined, context(cwd));
	const block = result.content[0]!;
	return { text: block.type === "text" ? block.text : "", isError: result.isError === true };
}

test("the extension registers exactly outline and ast_search", () => {
	const { pi, registered } = fakeHost();
	piAstOutline(pi);

	assert.deepEqual(
		registered.tools.map(tool => tool.name),
		["outline", "ast_search"],
	);
	for (const tool of registered.tools) {
		assert.ok(tool.label.length > 0);
		assert.equal(typeof tool.execute, "function");
	}
});

test("parameter schemas stay faithful to the approved surface", () => {
	const outlineProperties = Object.keys(outlineSchema.properties);
	assert.deepEqual(outlineProperties, ["path", "lang"]);
	assert.deepEqual(outlineSchema.required, ["path"]);

	const searchProperties = Object.keys(astSearchSchema.properties);
	// `limit` is deliberately absent: the 50 match cap is a scoping prompt, not a dial for the model.
	assert.deepEqual(searchProperties, ["pat", "path", "lang", "skip"]);
	assert.deepEqual(astSearchSchema.required, ["pat"]);
});

test("prompt text stays inside its token budget", () => {
	const budget = { description: 240, snippet: 90, guidelines: 420 };
	for (const tool of [outlineTool, astSearchTool]) {
		assert.ok(tool.description.length <= budget.description, `${tool.name} description: ${tool.description.length}`);
		assert.ok((tool.promptSnippet ?? "").length <= budget.snippet, `${tool.name} snippet too long`);
		const guidelines = (tool.promptGuidelines ?? []).join(" ").length;
		assert.ok(guidelines <= budget.guidelines, `${tool.name} guidelines: ${guidelines}`);
		// Every guideline has to name its own tool: the host appends them without a tool prefix.
		for (const guideline of tool.promptGuidelines ?? []) {
			assert.match(guideline, new RegExp(tool.name), `${tool.name} guideline lacks its tool name: ${guideline}`);
		}
	}
});

test("outline returns the compact outline for a real file", async () => {
	const text = await call(outlineTool, { path: fixture("sample.py") }, fixture(""));
	assert.match(text.split("\n")[0]!, /sample\.py {2}Python {2}\d+L {2}\d+ items$/);
	assert.match(text, /class Rule {2}\{/);
});

test("ast_search returns grep-style lines for a real pattern", async () => {
	const text = await call(astSearchTool, { pat: "useState($$$ARGS)", path: fixture("sample.tsx") }, fixture(""));
	assert.match(text, /sample\.tsx:9: /);
	assert.match(text, /meta: ARGS=\[initial\]/);
});

test("the caller's cwd resolves relative paths", async () => {
	const project = await makeTempProject({ "rel.ts": "export function relative() {}\n" });
	try {
		const text = await call(outlineTool, { path: "rel.ts" }, project.dir);
		assert.match(text, /function relative/);
	} finally {
		await project.dispose();
	}
});

test("an unsupported language comes back as a tool result, not an error", async () => {
	const { text, isError } = await callWithFlag(outlineTool, { path: fixture("notes.txt") }, fixture(""));
	assert.equal(isError, false);
	assert.match(text, /unsupported language for .*notes\.txt \(\.txt\) -> use read or grep/);
});

test("a missing path becomes a readable error result", async () => {
	const { text, isError } = await callWithFlag(outlineTool, { path: fixture("nope.ts") }, fixture(""));
	assert.equal(isError, true);
	assert.match(text, /outline: .*No such file or directory/);
});

test("an invalid pattern request becomes a readable error result", async () => {
	const { text, isError } = await callWithFlag(astSearchTool, { pat: "  " }, fixture(""));
	assert.equal(isError, true);
	assert.match(text, /ast_search: `pat` must be a non-empty pattern/);
});

test("an aborted call reports the cancel instead of an error", async () => {
	const result = await (outlineTool as ToolDefinition<never>).execute(
		"call-1",
		{ path: fixture("sample.ts") } as never,
		AbortSignal.abort(),
		undefined,
		context(fixture("")),
	);
	const block = result.content[0]!;
	assert.equal(result.isError, undefined);
	assert.equal(block.type === "text" ? block.text : "", "outline aborted");
});

test("a missing ast-grep binary surfaces the install instruction", async () => {
	const previous = process.env.AST_GREP_BIN;
	process.env.AST_GREP_BIN = "/nonexistent/ast-grep";
	resetBinaryCache();
	try {
		const { text, isError } = await callWithFlag(outlineTool, { path: fixture("sample.ts") }, fixture(""));
		assert.equal(isError, true);
		assert.match(text, /AST_GREP_BIN=\/nonexistent\/ast-grep is not a runnable ast-grep binary/);
	} finally {
		if (previous === undefined) delete process.env.AST_GREP_BIN;
		else process.env.AST_GREP_BIN = previous;
		resetBinaryCache();
	}
});
