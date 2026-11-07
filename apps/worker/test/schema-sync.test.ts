import { env } from "cloudflare:workers";
import { getTableName } from "drizzle-orm";
import { getTableConfig, type SQLiteColumn } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { allTables } from "../src/db/schema";

// The SQL migrations are the source of truth (D-018). This test fails when the
// Drizzle schema in src/db/schema.ts drifts from the database they create.

function isInternalTable(name: string): boolean {
  return (
    name.startsWith("sqlite_") ||
    name.startsWith("_cf_") ||
    name === "d1_migrations"
  );
}

async function rows<T>(query: string, ...params: unknown[]): Promise<T[]> {
  const { results } = await env.DB.prepare(query)
    .bind(...params)
    .all<T>();
  return results;
}

interface ColumnShape {
  name: string;
  type: string;
  notNull: boolean;
  defaultSql: string | null;
}

interface IndexShape {
  name: string;
  unique: boolean;
  columns: string[];
}

interface ForeignKeyShape {
  from: string;
  table: string;
  to: string;
}

function defaultToSql(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  if (typeof value === "number") return String(value);
  throw new Error(`Unsupported default value: ${JSON.stringify(value)}`);
}

function byName<T extends { name: string }>(values: T[]): T[] {
  return [...values].sort((a, b) => a.name.localeCompare(b.name));
}

function byFrom(values: ForeignKeyShape[]): ForeignKeyShape[] {
  return [...values].sort((a, b) => a.from.localeCompare(b.from));
}

const configs = allTables.map((table) => getTableConfig(table));

describe("Drizzle schema matches the migrations", () => {
  it("has the same tables", async () => {
    const tables = await rows<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    );
    expect(
      tables
        .map((t) => t.name)
        .filter((name) => !isInternalTable(name))
        .sort(),
    ).toEqual(configs.map((c) => c.name).sort());
  });

  describe.each(configs.map((c) => [c.name, c] as const))("%s", (_, config) => {
    it("has the same columns, types, nullability and defaults", async () => {
      const actual = await rows<{
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
      }>(
        'SELECT name, type, "notnull", dflt_value FROM pragma_table_info(?)',
        config.name,
      );
      const expected: ColumnShape[] = config.columns.map((col) => ({
        name: col.name,
        type: col.getSQLType().toUpperCase(),
        notNull: col.notNull,
        defaultSql: defaultToSql(col.default),
      }));
      expect(
        byName(
          actual.map((col) => ({
            name: col.name,
            type: col.type.toUpperCase(),
            notNull: col.notnull === 1,
            defaultSql: col.dflt_value,
          })),
        ),
      ).toEqual(byName(expected));
    });

    it("has the same primary key", async () => {
      const actual = await rows<{ name: string }>(
        "SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk",
        config.name,
      );
      const composite = config.primaryKeys[0];
      const expected = composite
        ? composite.columns.map((col) => col.name)
        : config.columns.filter((col) => col.primary).map((col) => col.name);
      expect(actual.map((row) => row.name)).toEqual(expected);
    });

    it("has the same indexes and unique constraints", async () => {
      const list = await rows<{
        name: string;
        is_unique: number;
        origin: string;
      }>(
        'SELECT name, "unique" AS is_unique, origin FROM pragma_index_list(?)',
        config.name,
      );
      const columnsOf = async (index: string): Promise<string[]> =>
        (
          await rows<{ name: string }>(
            "SELECT name FROM pragma_index_info(?) ORDER BY seqno",
            index,
          )
        ).map((row) => row.name);

      // Indexes created with CREATE INDEX.
      const actualIndexes: IndexShape[] = [];
      // UNIQUE constraints declared in CREATE TABLE.
      const actualUniques: string[][] = [];
      for (const index of list) {
        if (index.origin === "c") {
          actualIndexes.push({
            name: index.name,
            unique: index.is_unique === 1,
            columns: await columnsOf(index.name),
          });
        } else if (index.origin === "u") {
          actualUniques.push(await columnsOf(index.name));
        }
      }

      const expectedIndexes: IndexShape[] = config.indexes.map((index) => ({
        name: index.config.name,
        unique: index.config.unique,
        columns: index.config.columns.map((col) => (col as SQLiteColumn).name),
      }));
      const expectedUniques: string[][] = [
        ...config.columns
          .filter((col) => col.isUnique)
          .map((col) => [col.name]),
        ...config.uniqueConstraints.map((u) => u.columns.map((c) => c.name)),
      ];

      expect(byName(actualIndexes)).toEqual(byName(expectedIndexes));
      expect(actualUniques.map((cols) => cols.join(",")).sort()).toEqual(
        expectedUniques.map((cols) => cols.join(",")).sort(),
      );
    });

    it("has the same foreign keys", async () => {
      const actual = await rows<ForeignKeyShape>(
        'SELECT "from", "table", "to" FROM pragma_foreign_key_list(?)',
        config.name,
      );
      const expected: ForeignKeyShape[] = config.foreignKeys.flatMap((fk) => {
        const ref = fk.reference();
        return ref.columns.map((col, i) => ({
          from: col.name,
          table: getTableName(ref.foreignTable),
          to: ref.foreignColumns[i]?.name ?? "",
        }));
      });
      expect(byFrom(actual)).toEqual(byFrom(expected));
    });

    it("has the same named CHECK constraints", async () => {
      const [table] = await rows<{ sql: string }>(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
        config.name,
      );
      const actual = [
        ...(table?.sql ?? "").matchAll(/CONSTRAINT\s+(\w+)\s+CHECK/g),
      ].map((match) => match[1]);
      // Every CHECK must be named, or the comparison would miss it.
      const allChecks = (table?.sql ?? "").match(/\bCHECK\s*\(/g) ?? [];
      expect(allChecks.length).toBe(actual.length);
      expect(actual.sort()).toEqual(config.checks.map((c) => c.name).sort());
    });
  });
});
