import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["**/*.test.ts"],
		exclude: configDefaults.exclude,
		setupFiles: ["./test/setup.ts"],
		// setup.ts performs dynamic imports inside beforeEach (see header comment
		// in test/setup.ts); raised so cold-cache worker warm-up does not time out.
		hookTimeout: 30_000,
		testTimeout: 15_000,
		unstubGlobals: true,
		clearMocks: true,
		restoreMocks: true,
		passWithNoTests: true,
	},
});
