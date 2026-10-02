/**
 * Auth.js configuration for Google OAuth and username-based Prisma accounts.
 * Regular username-only sign-in does not verify identity; the admin username is
 * separately gated by a server-side password before its signed session is elevated.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { prisma } from "@/lib/prisma";

const providers: NextAuthOptions["providers"] = [];
const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim();
const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
const adminUsername = process.env.ADMIN_USERNAME?.trim() || "iiluvmemo-admin";

/** Compares fixed-size password digests without leaking character-by-character timing. */
function isAdminPasswordValid(suppliedPassword: unknown): boolean {
	const configuredPassword = process.env.ADMIN_PASSWORD;
	if (typeof suppliedPassword !== "string" || !configuredPassword) {
		return false;
	}

	const suppliedDigest = createHash("sha256").update(suppliedPassword).digest();
	const configuredDigest = createHash("sha256").update(configuredPassword).digest();
	return timingSafeEqual(suppliedDigest, configuredDigest);
}

if (googleClientId && googleClientSecret) {
	providers.push(GoogleProvider({ clientId: googleClientId, clientSecret: googleClientSecret }));
}

	providers.push(CredentialsProvider({
		name: "Username",
		credentials: {
			username: {
				label: "Username",
				type: "text",
			},
			password: {
				label: `Admin password (required for ${adminUsername})`,
				type: "password",
				placeholder: "Leave blank for regular usernames",
			},
		},
		/**
		 * Finds or creates a user represented by the submitted username.
		 * @param credentials Provider credentials supplied by Auth.js.
		 * @returns A session user object, or null when the username is invalid.
		 * @sideEffects Creates a User row when the username is new.
		 */
		async authorize(credentials) {
			const username = credentials?.username;

			if (typeof username !== "string" || username.trim().length === 0) {
				return null;
			}

			const normalizedUsername = username.trim();
			const isAdmin = normalizedUsername === adminUsername;
			if (isAdmin && !isAdminPasswordValid(credentials?.password)) {
				return null;
			}

			const existingUser = await prisma.user.findUnique({
				where: { username: normalizedUsername },
			});

			if (existingUser) {
				return {
					id: existingUser.id,
					name: existingUser.name ?? existingUser.username,
					email: existingUser.email,
					isAdmin,
				};
			}

			const user = await prisma.user.create({
				data: {
					username: normalizedUsername,
					name: normalizedUsername,
				},
			});

			return {
				id: user.id,
				name: user.name,
				email: user.email,
				isAdmin,
			};
		},
	}));

export const authOptions: NextAuthOptions = {
  adapter: PrismaAdapter(prisma),
	pages: {
	 signIn: "/auth/signin",
	},
  session: {
    strategy: "jwt",
  },
  providers,
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
		const isAdmin = (user as typeof user & { isAdmin?: boolean }).isAdmin === true;
		token.isAdmin = isAdmin;
		if (isAdmin) {
			token.adminAuthenticatedAt = Date.now();
		} else {
			delete token.adminAuthenticatedAt;
		}
      }

      return token;
    },
    /**
     * Exposes the database user ID to server-side session consumers.
     * @param session Session object returned to the application.
     * @param token JWT containing the authenticated user ID.
     * @returns The session augmented with `session.user.id`.
     */
    async session({ session, token }) {
      if (session.user && token.id) {
        session.user.id = token.id;
		const adminAge = typeof token.adminAuthenticatedAt === "number"
			? Date.now() - token.adminAuthenticatedAt
			: Number.POSITIVE_INFINITY;
		session.user.isAdmin = token.isAdmin === true && adminAge >= 0 && adminAge < 8 * 60 * 60 * 1000;
      }

      return session;
    },
  },
};
