import type { AgentToolResult, ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { outline } from "./outline.ts";
import { AstGrepAbortError, AstGrepError } from "./runner.ts";
import { astSearch } from "./search.ts";

/**
 * Tool surface for the `pi` host.
 *
 * The library below this file is host-agnostic: `outline.ts` and `search.ts` return text and throw typed errors,
 * so this entry point only owns the two things the host cares about — the schemas the model sees and the rule
 * that a tool call never rejects.
 */

/**
 * `path` stays a single string so the schema matches the built-in tools' habit; semicolon lists and globs are
 * parsed in `paths.ts` rather than costing schema tokens here.
 */
export const outlineSchema = Type.Object({
	path: Type.String({ description: "File or directory to outline" }),
	lang: Type.Optional(Type.String({ description: "Language override, e.g. cpp for ambiguous .h files" })),
});

export const astSearchSchema = Type.Object({
	pat: Type.String({ description: "One AST pattern: $NAME one node, $$$ARGS zero or more, $_ unbound" }),
	path: Type.Optional(Type.String({ description: "File, directory, or glob, e.g. 'src/**/*.ts' (default: .)" })),
	lang: Type.Optional(Type.String({ description: "Language override for ambiguous extensions" })),
	skip: Type.Optional(Type.Number({ description: "Matches to skip, for paging" })),
});

export const outlineTool: ToolDefinition<typeof outlineSchema> = {
	name: "outline",
	label: "Outline",
	description:
		"File or directory structure without bodies: symbols with 1-based line ranges and direct member digests, parsed from the AST. Cheaper than reading a whole file when you only need its shape.",
	promptSnippet: "List a file's symbols and line ranges without bodies (AST outline)",
	promptGuidelines: [
		"Use outline before read when you need a file's structure: it returns line ranges, so a follow-up read with offset/limit skips bodies.",
		"outline lists only exported symbols for a directory and the full structure for one file; name a file when you need private helpers.",
	],
	parameters: outlineSchema,
	async execute(_toolCallId, params, signal, _onUpdate, ctx) {
		return runTool("outline", () => outline({ path: params.path, lang: params.lang, signal, cwd: ctx.cwd }));
	},
};

export const astSearchTool: ToolDefinition<typeof astSearchSchema> = {
	name: "ast_search",
	label: "AST Search",
	description:
		"Structural code search: matches AST shape instead of text, so spacing, quotes, and arrow-vs-function forms do not matter. One pattern per call; keep path narrow.",
	promptSnippet: "Search code by AST pattern (structure-aware, beats grep for syntax shape)",
	promptGuidelines: [
		"Use ast_search when the spelling is unknown but the syntax shape is: calls, declarations, imports. Use grep for literal text.",
		"In ast_search patterns a repeated metavariable must match identical code, and non-standalone patterns need wrapping, e.g. 'class $_ { $$$BODY }'.",
	],
	parameters: astSearchSchema,
	async execute(_toolCallId, params, signal, _onUpdate, ctx) {
		return runTool("ast_search", () =>
			astSearch({
				pat: params.pat,
				path: params.path,
				lang: params.lang,
				skip: params.skip,
				signal,
				cwd: ctx.cwd,
			}),
		);
	},
};

export default function piAstOutline(pi: ExtensionAPI): void {
	pi.registerTool(outlineTool);
	pi.registerTool(astSearchTool);
}

/**
 * Turns a library failure into a tool result. Errors thrown out of `execute` reach the model as an opaque
 * "tool failed", so the message the library wrote is what has to survive here.
 */
async function runTool(tool: "outline" | "ast_search", run: () => Promise<string>): Promise<AgentToolResult<undefined>> {
	try {
		const text = await run();
		return { content: [{ type: "text", text }], details: undefined };
	} catch (error) {
		// A cancel is not a failure: the model asked for something that is no longer wanted.
		if (error instanceof AstGrepAbortError) return { content: [{ type: "text", text: `${tool} aborted` }], details: undefined };
		const message = error instanceof Error ? error.message : String(error);
		const text = error instanceof AstGrepError || message.startsWith(`${tool}:`) ? message : `${tool}: ${message}`;
		return { content: [{ type: "text", text }], details: undefined, isError: true };
	}
}
