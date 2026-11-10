// A D1 binding that records every statement the Worker executes, and whether
// it ran on its own or inside a batch() call. Tests pass it to callApp as
// `{ ...env, DB: spy.db }` to check how writes are grouped (M4-T2, D-040).
//
// The wrapped statements are Proxies over the real ones; batch() unwraps them
// before calling the real binding, so D1 behaves exactly as usual.

export type SqlCall = {
  sql: string;
  // Index of the batch() call that ran the statement, or null when the
  // statement ran on its own (run, all, first, raw).
  batch: number | null;
  // Values bound with bind(), in order ([] when nothing was bound).
  params: unknown[];
};

export type D1SpyHooks = {
  // Runs before each real batch() with the SQL of its statements and the
  // real binding, for example to write a competing row first.
  beforeBatch?: (sqls: readonly string[], real: D1Database) => Promise<void>;
  // Runs before each statement executed on its own (run, all, first, raw)
  // with its SQL and the real binding, for example to commit a competing
  // pick right before a guarded UPDATE (M10-T9-AC9).
  beforeStatement?: (sql: string, real: D1Database) => Promise<void>;
};

export type D1Spy = {
  db: D1Database;
  calls: SqlCall[];
  // SQL of each batch() call, in call order.
  batches: string[][];
};

const EXEC_METHODS = new Set<PropertyKey>(["run", "all", "first", "raw"]);

export function spyD1(real: D1Database, hooks: D1SpyHooks = {}): D1Spy {
  const calls: SqlCall[] = [];
  const batches: string[][] = [];
  const statements = new WeakMap<
    object,
    { real: D1PreparedStatement; sql: string; params: unknown[] }
  >();

  function wrap(
    stmt: D1PreparedStatement,
    sql: string,
    params: unknown[] = [],
  ): D1PreparedStatement {
    const proxy = new Proxy(stmt, {
      get(target, prop) {
        if (prop === "bind") {
          return (...values: unknown[]) =>
            wrap(target.bind(...values), sql, values);
        }
        const value: unknown = Reflect.get(target, prop, target);
        if (typeof value !== "function") {
          return value;
        }
        if (EXEC_METHODS.has(prop)) {
          const { beforeStatement } = hooks;
          if (beforeStatement !== undefined) {
            return async (...args: unknown[]): Promise<unknown> => {
              await beforeStatement(sql, real);
              calls.push({ sql, batch: null, params });
              return (value as (...a: unknown[]) => unknown).apply(
                target,
                args,
              );
            };
          }
          return (...args: unknown[]): unknown => {
            calls.push({ sql, batch: null, params });
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        return (value as (...a: unknown[]) => unknown).bind(target);
      },
    });
    statements.set(proxy, { real: stmt, sql, params });
    return proxy;
  }

  async function batch<T>(
    stmts: D1PreparedStatement[],
  ): Promise<D1Result<T>[]> {
    const index = batches.length;
    const entries = stmts.map(
      (stmt) =>
        statements.get(stmt) ?? { real: stmt, sql: "<unknown>", params: [] },
    );
    const sqls = entries.map((entry) => entry.sql);
    batches.push(sqls);
    for (const entry of entries) {
      calls.push({ sql: entry.sql, batch: index, params: entry.params });
    }
    if (hooks.beforeBatch !== undefined) {
      await hooks.beforeBatch(sqls, real);
    }
    return real.batch<T>(entries.map((entry) => entry.real));
  }

  const db = new Proxy(real, {
    get(target, prop) {
      if (prop === "prepare") {
        return (sql: string) => wrap(target.prepare(sql), sql);
      }
      if (prop === "batch") {
        return batch;
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function"
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });

  return { db, calls, batches };
}

// An INSERT into the picks table (raw SQL or Drizzle, quoted or not).
export function isPicksInsert(sql: string): boolean {
  return /\binsert\b(?:\s+or\s+\w+)?\s+into\s+["`[]?picks["`\]]?(?=[\s(])/i.test(
    sql,
  );
}

// An UPDATE of the draft_players table (raw SQL or Drizzle, quoted or not).
export function isDraftPlayersUpdate(sql: string): boolean {
  return /\bupdate\s+["`[]?draft_players["`\]]?(?=\s)/i.test(sql);
}

// An UPDATE of the drafts table.
export function isDraftsUpdate(sql: string): boolean {
  return /\bupdate\s+["`[]?drafts["`\]]?(?=\s)/i.test(sql);
}

// An INSERT into the matches table (raw SQL or Drizzle, quoted or not).
export function isMatchesInsert(sql: string): boolean {
  return /\binsert\b(?:\s+or\s+\w+)?\s+into\s+["`[]?matches["`\]]?(?=[\s(])/i.test(
    sql,
  );
}
