/** TypeScript declarations extending Auth.js with the persisted user ID. */
import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  /** Authenticated application user with optional server-issued admin status. */
  interface User {
    isAdmin?: boolean;
  }

  /** Application session shape with the persisted database user ID. */
  interface Session {
    user: {
      id: string;
      isAdmin: boolean;
    } & DefaultSession["user"];
  }
}

declare module "next-auth/jwt" {
  /** JWT extension carrying the persisted database user ID. */
  interface JWT {
    id?: string;
    isAdmin?: boolean;
    adminAuthenticatedAt?: number;
  }
}
