-- Integration credentials, so providers are configured in the admin panel rather
-- than by environment variable and a redeploy.
CREATE TABLE IF NOT EXISTS "integrations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
  "provider" text NOT NULL,
  "name" text,
  "enabled" boolean DEFAULT false NOT NULL,
  "config" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "secrets" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "status" text DEFAULT 'unconfigured' NOT NULL,
  "last_tested_at" timestamp with time zone,
  "last_error" text,
  "updated_by_id" uuid REFERENCES "user_org_memberships"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "integrations_org_provider_idx"
  ON "integrations" ("organization_id", "provider");
