import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

/** Configures Node tests to resolve Next's server-only package condition. */
export default defineConfig({
	resolve: {
		alias: {
			"server-only": fileURLToPath(
				new URL("./node_modules/server-only/empty.js", import.meta.url),
			),
			"@": fileURLToPath(new URL("./src", import.meta.url)),
		},
		conditions: ["react-server"],
	},
	test: {
		environment: "node",
	},
});