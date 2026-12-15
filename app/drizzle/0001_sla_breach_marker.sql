-- Idempotency marker for the stage-SLA sweep. NULL means "not yet raised for the
-- current stage entry"; the sweep re-arms whenever stage_entered_at moves past it.
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "sla_breach_raised_at" timestamp with time zone;
CREATE INDEX IF NOT EXISTS "leads_sla_sweep_idx" ON "leads" ("stage_id", "stage_entered_at") WHERE "deleted_at" IS NULL;
