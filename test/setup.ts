import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach } from "vitest";

const TEST_HOME = mkdtempSync(join(tmpdir(), "rpiv-todo-test-home-"));
process.env.HOME = TEST_HOME;
process.env.USERPROFILE = TEST_HOME;
delete process.env.PI_CODING_AGENT_DIR;
delete process.env.XDG_CONFIG_HOME;

process.once("exit", () => {
	try {
		rmSync(TEST_HOME, { recursive: true, force: true });
	} catch {
		// Best-effort cleanup on exit.
	}
});

const I18N_SYMBOL = Symbol.for("rpiv-i18n");

// Package modules are imported dynamically inside beforeEach (NOT statically at
// the top of this file) so `process.env.HOME = TEST_HOME` runs before any
// module captures `homedir()`, and so tests calling `vi.mock(...)` remain the
// first loader of the modules they mock.
beforeEach(async () => {
	delete process.env.PI_CODING_AGENT_DIR;
	delete process.env.XDG_CONFIG_HOME;

	const todo = await import("../todo.ts");
	todo.__resetState();

	const i18n = await import("@juicesharp/rpiv-i18n");
	i18n.__resetState();

	delete (globalThis as Record<symbol, unknown>)[I18N_SYMBOL];

	const home = process.env.HOME!;
	rmSync(join(home, ".config", "rpiv-todo", "config.json"), { force: true });
	rmSync(join(home, ".config", "rpiv-i18n", "locale.json"), { force: true });
	rmSync(join(home, ".config", "pi", "agent"), { recursive: true, force: true });
	rmSync(join(home, ".pi", "agent"), { recursive: true, force: true });
});
