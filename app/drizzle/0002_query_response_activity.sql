-- A reply to a query is a distinct thing that happened to a lead. Recording it as a
-- note would bury it among notes; recording it as query_closed would misreport every
-- reply that does not close the query.
ALTER TYPE "activity_type" ADD VALUE IF NOT EXISTS 'query_responded';
