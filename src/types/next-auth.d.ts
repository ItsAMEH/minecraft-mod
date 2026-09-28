/** TypeScript declarations extending Auth.js with the persisted user ID. */
import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  /** Application session shape with the persisted database user ID. */
  interface Session {
    user: {
      id: string;
    } & DefaultSession["user"];
  }
}

declare module "next-auth/jwt" {
  /** JWT extension carrying the persisted database user ID. */
  interface JWT {
    id?: string;
  }
}
