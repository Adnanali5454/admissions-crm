-- Redemption ledger for coupons and scholarships.
--
-- Until now the only record that a code had been used was the adjustment's id
-- sitting in payments.adjustment_ids. That answers "what does this student owe"
-- and nothing else. It cannot answer the question a discount code actually
-- raises, which is who has been handing it out: codes leak, and a staff-only
-- code circulating publicly looks exactly like a popular campaign until somebody
-- reconciles the month.
--
-- So every application and every removal is written here, with the lead, the
-- counsellor who did it, the payment, the amount it took off, and whether an
-- approval was overridden to allow it.
CREATE TABLE IF NOT EXISTS fee_adjustment_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  adjustment_id uuid NOT NULL REFERENCES fee_adjustments(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id),
  payment_id uuid REFERENCES payments(id) ON DELETE SET NULL,
  application_id uuid REFERENCES applications(id) ON DELETE SET NULL,
  -- The counsellor. Nullable because the worker can apply an automatic discount
  -- and a redemption with no person attached is still a redemption.
  actor_id uuid REFERENCES user_org_memberships(id),
  code text,
  amount_before numeric(12,2),
  amount_after numeric(12,2),
  discount numeric(12,2),
  currency text NOT NULL DEFAULT 'INR',
  approval_overridden boolean NOT NULL DEFAULT false,
  -- 'applied' or 'removed'. A removal is kept rather than deleting the row, so
  -- the pattern of apply-then-remove is visible instead of invisible.
  action text NOT NULL DEFAULT 'applied',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS far_adjustment_idx ON fee_adjustment_redemptions (organization_id, adjustment_id, created_at DESC);
CREATE INDEX IF NOT EXISTS far_lead_idx ON fee_adjustment_redemptions (lead_id);
CREATE INDEX IF NOT EXISTS far_actor_idx ON fee_adjustment_redemptions (organization_id, actor_id, created_at DESC);
