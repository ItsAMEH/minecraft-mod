import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	findUser: vi.fn(),
	createUser: vi.fn(),
}));

vi.mock("@auth/prisma-adapter", () => ({ PrismaAdapter: () => ({}) }));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique: mocks.findUser, create: mocks.createUser } } }));
vi.mock("next-auth/providers/google", () => ({
	default: (options: { clientId: string; clientSecret: string }) => ({ id: "google", options }),
}));
vi.mock("next-auth/providers/credentials", () => ({
	default: (options: Record<string, unknown>) => ({ id: "credentials", ...options }),
}));

async function getProviderIds(nodeEnvironment: string, clientId: string, clientSecret: string): Promise<string[]> {
	vi.resetModules();
	vi.stubEnv("NODE_ENV", nodeEnvironment);
	vi.stubEnv("GOOGLE_CLIENT_ID", clientId);
	vi.stubEnv("GOOGLE_CLIENT_SECRET", clientSecret);
	const { authOptions } = await import("@/lib/auth");
	return authOptions.providers.map((provider) => provider.id);
}

async function getCredentialsProvider() {
	vi.resetModules();
	const { authOptions } = await import("@/lib/auth");
	return authOptions.providers.find((provider) => provider.id === "credentials") as unknown as {
		credentials: Record<string, { value?: string }>;
		authorize(credentials: Record<string, unknown>): Promise<unknown>;
	};
}

describe("Auth.js provider configuration", () => {
	afterEach(() => {
		vi.clearAllMocks();
		vi.unstubAllEnvs();
		vi.resetModules();
	});

	it("enables Google and username sign-in in production", async () => {
		await expect(getProviderIds("production", "google-client", "google-secret"))
			.resolves.toEqual(["google", "credentials"]);
	});

	it("keeps username sign-in available in development", async () => {
		await expect(getProviderIds("development", "google-client", "google-secret"))
			.resolves.toEqual(["google", "credentials"]);
	});

	it("keeps username sign-in when Google credentials are incomplete", async () => {
		await expect(getProviderIds("production", "google-client", ""))
			.resolves.toEqual(["credentials"]);
	});

	it("routes Auth.js through the conditional custom sign-in page", async () => {
		vi.resetModules();
		const { authOptions } = await import("@/lib/auth");

		expect(authOptions.pages?.signIn).toBe("/auth/signin");
	});

	it("requires the separately configured password before looking up the admin username", async () => {
		vi.stubEnv("ADMIN_PASSWORD", "a-strong-admin-password-with-32-chars");
		const provider = await getCredentialsProvider();
		const result = await provider.authorize({ username: "iiluvmemo-admin" });

		expect(provider.credentials.password).toBeDefined();
		expect(result).toBeNull();
		expect(mocks.findUser).not.toHaveBeenCalled();
	});

	it("keeps unrelated usernames on the password-free sign-in path", async () => {
		mocks.findUser.mockResolvedValue({ id: "PLAYER_USER", username: "tabletop-player", name: "tabletop-player", email: null });
		const provider = await getCredentialsProvider();

		await expect(provider.authorize({ username: "tabletop-player" }))
			.resolves.toMatchObject({ id: "PLAYER_USER", isAdmin: false });
	});

	it("accepts a short configured admin password and marks its session as admin", async () => {
		const adminPassword = "x";
		vi.stubEnv("ADMIN_PASSWORD", adminPassword);
		mocks.findUser.mockResolvedValue({ id: "ADMIN_USER", username: "iiluvmemo-admin", name: null, email: null });
		const provider = await getCredentialsProvider();

		await expect(provider.authorize({ username: "iiluvmemo-admin", password: adminPassword }))
			.resolves.toMatchObject({ id: "ADMIN_USER", isAdmin: true });
	});
});