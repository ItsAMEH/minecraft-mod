/**
 * Auth.js configuration for development credentials and Prisma-backed users.
 * The credentials provider is intentionally development-only and accepts a
 * username so the rest of the product can be exercised before real auth exists.
 */
import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { prisma } from "@/lib/prisma";

export const authOptions: NextAuthOptions = {
  adapter: PrismaAdapter(prisma),
  session: {
    strategy: "jwt",
  },
  providers: [
    CredentialsProvider({
      name: "Development Credentials",
      credentials: {
        username: {
          label: "Username",
          type: "text",
        },
      },
      /**
       * Finds or creates the development user represented by the submitted username.
       * @param credentials Provider credentials supplied by Auth.js.
       * @returns A session user object, or null when the username is invalid.
       * @sideEffects Creates a User row when the username is new.
       */
      async authorize(credentials) {
        const username = credentials?.username;

        if (typeof username !== "string" || username.trim().length === 0) {
          return null;
        }

          /**
           * Copies the durable database user ID into the JWT for later requests.
           * @param token Auth.js token being issued or refreshed.
           * @param user Authenticated user present during initial sign-in.
           * @returns The token containing the user ID when available.
           */
        const normalizedUsername = username.trim();
        const existingUser = await prisma.user.findUnique({
          where: { username: normalizedUsername },
        });

        if (existingUser) {
          return {
            id: existingUser.id,
            name: existingUser.name ?? existingUser.username,
            email: existingUser.email,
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
        };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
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
      }

      return session;
    },
  },
};
