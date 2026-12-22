-- Imports from another CRM are stored under neutral names. Renames what older versions wrote; re-running changes nothing.
UPDATE leads SET creation_source='import_crm' WHERE creation_source='import_edmission';
UPDATE leads SET external_ids = (external_ids - 'edmission_lead_id') || jsonb_build_object('legacy_lead_id', external_ids->'edmission_lead_id')
 WHERE external_ids ? 'edmission_lead_id';
UPDATE migration_runs SET source_system='crm_export' WHERE source_system='edmission_export';
