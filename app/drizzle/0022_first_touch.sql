-- First-touch SLA escalation level: 0 none, 1 owner warned, 2 manager warned, 3 re-pooled.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS first_touch_escalation int NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS pre_due_reminders int NOT NULL DEFAULT 0;
