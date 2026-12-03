import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

// Only public source data is stored here. Browser-local business decisions and
// profiles remain separate from this shared, owner-private source cache.
export const sourceSnapshots = sqliteTable('source_snapshots', {
  sourceId: text('source_id').primaryKey(),
  fetchedAt: integer('fetched_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  payload: text('payload').notNull(),
});

export const sourceChecks = sqliteTable('source_checks', {
  sourceId: text('source_id').primaryKey(),
  checkedAt: integer('checked_at').notNull(),
  payload: text('payload').notNull(),
});
