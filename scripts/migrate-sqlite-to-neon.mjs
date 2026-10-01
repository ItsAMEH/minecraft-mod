/**
 * Copies the existing SQLite application data into the isolated Neon migration database.
 * Requires Node.js with node:sqlite, a PostgreSQL Prisma Client, and the Neon development
 * branch connection variables loaded from .env. The SQLite source is opened read-only.
 * Side effects: inserts rows into minecraft_mod on app-migration-dev in one transaction.
 */
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { PrismaClient } from "@prisma/client";

const expectedBranch = "app-migration-dev";
const expectedDatabase = "minecraft_mod";

const tableSpecs = [
	{ table: "User", model: "user", dateFields: ["created_at"] },
	{ table: "Campaign", model: "campaign", dateFields: ["memoryUpdatedAt", "activeRequestAt"], deferNarrativeSessionId: true },
	{ table: "Item", model: "item", jsonFields: ["statModifiers"] },
	{ table: "Character", model: "character", dateFields: ["created_at"] },
	{ table: "Account", model: "account" },
	{ table: "Session", model: "session", dateFields: ["expires"] },
	{ table: "VerificationToken", model: "verificationToken", dateFields: ["expires"] },
	{ table: "NarrativeSession", model: "narrativeSession", dateFields: ["createdAt", "updatedAt"] },
	{ table: "Message", model: "message", dateFields: ["timestamp"] },
	{ table: "CampaignFact", model: "campaignFact", jsonFields: ["who", "embedding"], booleanFields: ["permanent"], dateFields: ["resolvedAt", "createdAt"] },
	{ table: "EncounterParticipant", model: "encounterParticipant", booleanFields: ["isActive"] },
	{ table: "InventoryItem", model: "inventoryItem", booleanFields: ["isEquipped"] },
	{ table: "Currency", model: "currency" },
	{ table: "PinnedFactRow", model: "pinnedFactRow", jsonFields: ["who", "embedding"], booleanFields: ["permanent"] },
	{ table: "LedgerEntryRow", model: "ledgerEntryRow", jsonFields: ["involvedEntities", "sourceFactIds"] },
	{ table: "TurnRow", model: "turnRow", dateFields: ["createdAt"] },
	{ table: "EventCooldownRow", model: "eventCooldownRow" },
];

/**
 * Converts SQLite scalar representations to values accepted by Prisma's PostgreSQL client.
 * @param rows Rows read from one SQLite table.
 * @param spec Table-specific JSON, boolean, and date fields.
 * @returns Normalized row objects without changing their identifiers or values.
 */
function normalizeRows(rows, spec) {
	return rows.map((sourceRow) => {
		const row = { ...sourceRow };
		for (const field of spec.jsonFields ?? []) {
			if (typeof row[field] === "string") {
				row[field] = JSON.parse(row[field]);
			}
		}
		for (const field of spec.booleanFields ?? []) {
			if (row[field] !== null && row[field] !== undefined) {
				row[field] = Boolean(row[field]);
			}
		}
		for (const field of spec.dateFields ?? []) {
			if (row[field] !== null && row[field] !== undefined) {
				const date = new Date(row[field]);
				if (Number.isNaN(date.valueOf())) {
					throw new Error(`Invalid SQLite date in ${spec.table}.${field}.`);
				}
				row[field] = date;
			}
		}
		return row;
	});
}

/**
 * Reads one known model table using a quoted identifier.
 * @param database Read-only SQLite connection.
 * @param table Table name from the fixed import specification.
 * @returns All rows from the table.
 */
function readTable(database, table) {
	const quotedTable = `"${table.replaceAll('"', '""')}"`;
	return database.prepare(`SELECT * FROM ${quotedTable}`).all();
}

/**
 * Copies the local SQLite rows to the clean development database.
 * @returns Resolves after all source row counts have been inserted and verified.
 * @sideEffects Opens the SQLite source read-only and commits one Neon transaction.
 */
async function migrateData() {
	const sourcePath = resolve(process.env.SQLITE_SOURCE_PATH ?? "prisma/dev.db");
	const branch = process.env.NEON_BRANCH;
	const targetUrl = process.env.DATABASE_URL_UNPOOLED;
	if (branch !== expectedBranch) {
		throw new Error(`Refusing import: NEON_BRANCH must be ${expectedBranch}.`);
	}
	if (!targetUrl) {
		throw new Error("DATABASE_URL_UNPOOLED is required for the import.");
	}
	const target = new URL(targetUrl);
	if (target.pathname !== `/${expectedDatabase}` || target.hostname.includes("-pooler")) {
		throw new Error(`Refusing import: use the direct ${expectedDatabase} connection for ${expectedBranch}.`);
	}

	const sqlite = new DatabaseSync(sourcePath, { readOnly: true });
	const sourceTables = new Set(
		sqlite.prepare("SELECT name FROM sqlite_master WHERE type = ?").all("table").map(({ name }) => name),
	);
	const sourceRows = new Map();
	try {
		for (const spec of tableSpecs) {
			if (!sourceTables.has(spec.table)) {
				throw new Error(`Required SQLite table ${spec.table} was not found.`);
			}
			sourceRows.set(spec.table, normalizeRows(readTable(sqlite, spec.table), spec));
		}
	} finally {
		sqlite.close();
	}

	const prisma = new PrismaClient({ datasources: { db: { url: targetUrl } } });
	try {
		const importedCounts = await prisma.$transaction(async (transaction) => {
			for (const spec of tableSpecs) {
				const existingCount = await transaction[spec.model].count();
				if (existingCount !== 0) {
					throw new Error(`Refusing import: Neon table ${spec.table} is not empty.`);
				}
			}

			const counts = {};
			for (const spec of tableSpecs) {
				const rows = sourceRows.get(spec.table);
				const data = spec.deferNarrativeSessionId
					? rows.map((row) => ({ ...row, narrativeSessionId: null }))
					: rows;
				const result = data.length > 0
					? await transaction[spec.model].createMany({ data })
					: { count: 0 };
				if (result.count !== rows.length) {
					throw new Error(`Import count mismatch for ${spec.table}.`);
				}
				counts[spec.table] = result.count;
			}

			for (const campaign of sourceRows.get("Campaign")) {
				if (campaign.narrativeSessionId) {
					await transaction.campaign.update({
						where: { id: campaign.id },
						data: { narrativeSessionId: campaign.narrativeSessionId },
					});
				}
			}
			return counts;
		}, { maxWait: 10_000, timeout: 120_000 });

		for (const [table, count] of Object.entries(importedCounts)) {
			console.log(`${table}: ${count} rows imported`);
		}
	} finally {
		await prisma.$disconnect();
	}
}

migrateData().catch((error) => {
	console.error(`SQLite-to-Neon import failed: ${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
});