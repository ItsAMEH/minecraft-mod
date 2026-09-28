/**
 * Provides the process-wide Prisma Client used by server-side application code.
 * Keeping one client in development prevents hot reloads from exhausting the
 * SQLite connection pool; production receives a normal module-scoped client.
 */
import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

/** Shared Prisma Client instance for database reads and writes. */
export const prisma =
  globalForPrisma.prisma ?? new PrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
