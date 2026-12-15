-- Lead references were 'L-YYMMDD-' plus four random hex characters: 65,536 values a day, so a few hundred
-- leads in one day (or a 37,000-row import) collides on leads_org_reference_idx and the lead is refused.
-- Every creation path now takes the suffix from this sequence instead. It starts at 0x10000 so its hex is
-- always five or more characters and can never equal an older four-character reference.
CREATE SEQUENCE IF NOT EXISTS lead_ref_seq START WITH 65536;
