import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const enquiries = sqliteTable('enquiries', {
  id: text('id').primaryKey().notNull(),
  payloadHash: text('payload_hash').notNull(),
  detailsJson: text('details_json').notNull(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  notificationStatus: text('notification_status').notNull().default('pending'),
  notificationAttempts: integer('notification_attempts').notNull().default(0),
  firstAttemptAt: integer('first_attempt_at'),
  nextAttemptAt: integer('next_attempt_at').notNull().default(0),
  claimUntil: integer('claim_until').notNull().default(0),
  claimToken: text('claim_token'),
  mailPayload: text('mail_payload'),
  mailId: text('mail_id'),
  mailAcceptedAt: integer('mail_accepted_at'),
  lastError: text('last_error')
}, table => [
  check('notification_status_allowed', sql`${table.notificationStatus} IN ('pending', 'sending', 'accepted', 'needs_review')`),
  index('enquiry_outbox').on(table.notificationStatus, table.nextAttemptAt, table.claimUntil),
  index('enquiry_expiry').on(table.expiresAt)
]);
export const rateLimits = sqliteTable('rate_limits', {
  bucket: text('bucket').primaryKey().notNull(),
  count: integer('count').notNull(),
  expiresAt: integer('expires_at').notNull()
}, table => [index('rate_limit_expiry').on(table.expiresAt)]);
