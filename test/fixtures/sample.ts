import { readFile } from "node:fs/promises";
import type { Config } from "./config.js";

const DEFAULT_TIMEOUT = 5000;

export interface Rule {
	name: string;
	severity: "error" | "warn";
}

export function parseRule(text: string): Rule {
	const [name, severity] = text.split(":");
	return { name: name ?? "", severity: severity === "warn" ? "warn" : "error" };
}

export class RuleSet {
	private readonly rules = new Map<string, Rule>();

	add(rule: Rule): void {
		this.rules.set(rule.name, rule);
	}

	get(name: string): Rule | undefined {
		return this.rules.get(name);
	}

	size(): number {
		return this.rules.size;
	}
}

export interface LoadOptions {
	path: string;
	timeout?: number;
}

export type Loader = (options: LoadOptions) => Promise<Config>;

export enum Mode {
	Strict = "strict",
	Loose = "loose",
}

export const loadConfig = async (options: LoadOptions): Promise<Config> => {
	const raw = await readFile(options.path, "utf8");
	return { raw, timeout: options.timeout ?? DEFAULT_TIMEOUT };
};

export default loadConfig;
