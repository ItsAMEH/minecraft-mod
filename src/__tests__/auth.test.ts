import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@auth/prisma-adapter", () => ({ PrismaAdapter: () => ({}) }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("next-auth/providers/google", () => ({
	default: (options: { clientId: string; clientSecret: string }) => ({ id: "google", options }),
}));
vi.mock("next-auth/providers/credentials", () => ({
	default: () => ({ id: "credentials" }),
}));

async function getProviderIds(nodeEnvironment: string, clientId: string, clientSecret: string): Promise<string[]> {
	vi.resetModules();
	vi.stubEnv("NODE_ENV", nodeEnvironment);
	vi.stubEnv("GOOGLE_CLIENT_ID", clientId);
	vi.stubEnv("GOOGLE_CLIENT_SECRET", clientSecret);
	const { authOptions } = await import("@/lib/auth");
	return authOptions.providers.map((provider) => provider.id);
}

describe("Auth.js provider configuration", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.resetModules();
	});

	it("enables Google and never exposes username-only credentials in production", async () => {
		await expect(getProviderIds("production", "google-client", "google-secret"))
			.resolves.toEqual(["google"]);
	});

	it("keeps the development credentials provider local", async () => {
		await expect(getProviderIds("development", "google-client", "google-secret"))
			.resolves.toEqual(["google", "credentials"]);
	});

	it("does not advertise Google when only one OAuth setting is supplied", async () => {
		await expect(getProviderIds("production", "google-client", ""))
			.resolves.toEqual([]);
	});
});