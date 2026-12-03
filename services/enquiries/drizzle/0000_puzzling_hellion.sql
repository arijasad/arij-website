CREATE TABLE `enquiries` (
	`id` text PRIMARY KEY NOT NULL,
	`payload_hash` text NOT NULL,
	`details_json` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`notification_status` text DEFAULT 'pending' NOT NULL,
	`notification_attempts` integer DEFAULT 0 NOT NULL,
	`first_attempt_at` integer,
	`next_attempt_at` integer DEFAULT 0 NOT NULL,
	`claim_until` integer DEFAULT 0 NOT NULL,
	`claim_token` text,
	`mail_payload` text,
	`mail_id` text,
	`mail_accepted_at` integer,
	`last_error` text,
	CONSTRAINT "notification_status_allowed" CHECK("enquiries"."notification_status" IN ('pending', 'sending', 'accepted', 'needs_review'))
);
--> statement-breakpoint
CREATE INDEX `enquiry_outbox` ON `enquiries` (`notification_status`,`next_attempt_at`,`claim_until`);--> statement-breakpoint
CREATE INDEX `enquiry_expiry` ON `enquiries` (`expires_at`);--> statement-breakpoint
CREATE TABLE `rate_limits` (
	`bucket` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `rate_limit_expiry` ON `rate_limits` (`expires_at`);