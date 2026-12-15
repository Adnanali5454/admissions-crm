-- One-time sign-in codes sent by email. Only a keyed hash of the code is stored.
CREATE TABLE IF NOT EXISTS login_otps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  code_hash text NOT NULL,
  ip text,
  attempts int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_otps_email_idx ON login_otps (email, created_at DESC);
CREATE INDEX IF NOT EXISTS login_otps_ip_idx ON login_otps (ip, created_at DESC);
