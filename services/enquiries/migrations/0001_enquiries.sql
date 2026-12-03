CREATE TABLE enquiries (
  id TEXT PRIMARY KEY NOT NULL,
  payload_hash TEXT NOT NULL,
  details_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  notification_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (notification_status IN ('pending', 'sending', 'accepted', 'needs_review')),
  notification_attempts INTEGER NOT NULL DEFAULT 0,
  first_attempt_at INTEGER,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  claim_until INTEGER NOT NULL DEFAULT 0,
  claim_token TEXT,
  mail_payload TEXT,
  mail_id TEXT,
  mail_accepted_at INTEGER,
  last_error TEXT
);
CREATE INDEX enquiry_outbox ON enquiries(notification_status, next_attempt_at, claim_until);
CREATE INDEX enquiry_expiry ON enquiries(expires_at);
CREATE TABLE rate_limits (
  bucket TEXT PRIMARY KEY NOT NULL,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX rate_limit_expiry ON rate_limits(expires_at);

