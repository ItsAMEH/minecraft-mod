/** Auth.js HTTP adapter exposing sign-in and session endpoints through App Router. */
import NextAuth from "next-auth";
import { authOptions } from "@/lib/auth";

/** Bound Auth.js request handler configured with the shared application options. */
const handler = NextAuth(authOptions);

export { handler as GET, handler as POST };
