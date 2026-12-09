# pi-ast-outline

Two token-cheap code intelligence tools for the [Pi](https://github.com/earendil-works/pi) coding agent: an AST `outline` that lists a file's symbols with line ranges, and `ast_search` that matches syntax shape instead of text.

Reading a whole file to learn its structure is the most common way an agent burns context. A syntax-aware grep is the second: text search misses `foo(a)` vs `foo(b)` shape while flagging the same identifier in comments and strings. Both tools keep the answer short and leave the file on disk.

Both are thin wrappers over the [`ast-grep`](https://ast-grep.github.io) CLI, so every language ast-grep supports is covered without a parser dependency of our own.

## Install

```fish
# try it without installing
pi -e ~/Projects/pi-ast-outline

# or install it into the Pi settings
pi install npm:@firechickenmp4/pi-ast-outline
```

The npm package is scoped: the unscoped `pi-ast-outline` name belongs to an unrelated project that drives the `ast-outline` CLI instead of `ast-grep`.

Requirements: Node.js >= 22.18 and ast-grep 0.51 or newer (installed automatically as `@ast-grep/cli`).

## Tools

### `outline`

| Parameter | Type | Description |
| --- | --- | --- |
| `path` | string, required | File or directory to outline |
| `lang` | string, optional | Language override, e.g. `cpp` for ambiguous `.h` files |

A file reports its full structure as `start-end  symbolType name`, plus one level of member digests:

```
src/parser.ts  TypeScript  120L  8 items
11-14  function parseRule
16-30  class RuleSet  { 17-17 field rules, 19-21 method add, 23-25 method get, 27-29 method size }
32-35  interface LoadOptions  { 33-33 field path, 34-34 field timeout }
44-47  constant loadConfig
```

A directory reports only the exported surface, one names line per file:

```
src  6 files  37 items
src/outline.ts  constant: MAX_ITEMS; interface: OutlineEntry, OutlineFile, OutlineOptions; function: outline, renderOutline
```

Output is capped at 200 symbols (24 names per file in directory mode) with an explicit `narrow path` hint, so a generated file cannot flood the answer. Symbols ast-grep cannot parse still cost one line: the call reports `no symbols found` instead of failing.

### `ast_search`

| Parameter | Type | Description |
| --- | --- | --- |
| `pat` | string, required | One AST pattern: `$NAME` one node, `$$$ARGS` zero or more, `$_` unbound |
| `path` | string, optional | File, directory, or glob (default `.`); `;` separates several |
| `lang` | string, optional | Language override for ambiguous extensions |
| `skip` | number, optional | Matches to skip, for paging |

Output follows the built-in `grep` shape, so the model reads it the same way:

```
src/tool.ts:9: 	const [value, setValue] = useState(initial);
  meta: F=useState, ARGS=[initial]
src/tool.ts:24: 	if (pattern.length === 0) throw new Error("empty pattern");
```

There is no `limit` parameter. Results stop at 50 matches and the footer says `skip=50` for the next page: a structural query that returns more than that is a scoping mistake, not a request for a longer answer.

## Binary resolution

The CLI is located at call time, in this order:

1. `AST_GREP_BIN`, if set (a bad value fails loudly instead of silently running another binary)
2. the platform binary of the `@ast-grep/cli` dependency (`@ast-grep/cli-linux-x64-gnu/ast-grep` and friends)
3. the `node_modules/.bin/ast-grep` shim (a node wrapper, ~20 ms slower per call)
4. `ast-grep` or `sg` on `PATH`

Every candidate is confirmed by running `--version` and checking the banner, because `sg` is also the shadow-utils `setgroups` tool on most Linux distributions. Calls have a 10 s timeout and honour the caller's `AbortSignal` by killing the child process.

## Behaviour worth knowing

- `.gitignore` and hidden directories are respected: ast-grep walks with the same ignore rules as ripgrep.
- Directory outlines show exports only; name a file to see private helpers too.
- A file in a language ast-grep does not parse returns one sentence instead of an empty result: `outline: unsupported language for notes.txt (.txt) -> use read or grep`, or `-> use grep` for `ast_search`. An explicit `lang` always wins, so a forced language reports "no symbols" rather than "unsupported".
- A `;`-separated list may mix globs and plain paths: `src/*.ts; lib/foo.py` runs once per entry, because `--globs` would otherwise filter the plain path too.
- ast-grep reports file-level problems on stderr and still exits 0, so diagnostics are surfaced next to the results (deduped, capped at 20) rather than thrown away. A pattern that fails to parse and a pattern that matches nothing both exit 1, and the zero-result message says so.

Measured on Node 26 / Linux x86-64, spawned through the native binary: `outline` on a 4 kB file takes ~20 ms median, `ast_search` over a small directory ~4 ms.

## Attribution

The `ast_search` parameter surface and its skip-based paging follow [`oh-my-pi`](https://github.com/can1357/oh-my-pi), which established that a fixed match cap plus a `skip` cursor is cheaper than a `limit` dial. Parsing, language coverage, and outline extraction are provided by [`@ast-grep/cli`](https://github.com/ast-grep/ast-grep).

This repository is an independent, clean-room TypeScript implementation for native `pi` 1.8.0. It is not affiliated with `oh-my-pi`, `ast-grep`, or the `pi` project.

## License

MIT — see [LICENSE](LICENSE).

Third-party notices: parsing, language coverage, and outline extraction come from [`@ast-grep/cli`](https://github.com/ast-grep/ast-grep), distributed under the MIT license and installed as a regular npm dependency. This package contains no compiled ast-grep binaries of its own; npm resolves the platform-specific build (for example `@ast-grep/cli-linux-x64-gnu`) as an optional dependency of `@ast-grep/cli`.
