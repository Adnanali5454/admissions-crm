/**
 * Reference data captured from the live system during the teardown.
 *
 * This is the tenant's real operating configuration — the pipeline they actually
 * run, the loss reasons they actually record, the fields they actually collect —
 * carried over so the rebuild starts from reality rather than from a blank demo.
 *
 * Corrections applied, each traceable to docs/00-overview/findings.md:
 *  - Loss sub-stages are classified (contactability / qualification / genuine /
 *    competitive) so the 13 reasons can finally be analysed as three problems.
 *  - Uncontactable sub-stages set suppressesContact, which stops the 676-call
 *    pattern at source (A2).
 *  - Field keys are sanitised and stable; labels keep the original wording (A12).
 *  - The duplicate Status-Payment / Payment Status pair is resolved to one (A13).
 *  - Stage SLAs are set where the old system had none.
 */

export const JOURNEYS = [
  { key: 'raw', name: 'Raw', sortOrder: 0 },
  { key: 'lead', name: 'Lead', sortOrder: 1 },
];

export type SeedSubStage = {
  name: string;
  lossCategory?: 'contactability' | 'qualification' | 'genuine_loss' | 'competitive';
  suppressesContact?: boolean;
};

export type SeedStage = {
  name: string; color: string; isDefault?: boolean;
  followUpRequired?: boolean; noteRequired?: boolean;
  isDone?: boolean; isEnrollment?: boolean;
  suppressesContact?: boolean;
  slaHours?: number;
  subStages: SeedSubStage[];
};

export const LEAD_STAGES: SeedStage[] = [
  {
    name: 'Fresh Lead', color: '#3b82f6', isDefault: true, slaHours: 4,
    subStages: [{ name: 'Pending' }],
  },
  {
    name: 'Requested Callback', color: '#8b5cf6', followUpRequired: true, slaHours: 24,
    subStages: [{ name: 'Call Again' }],
  },
  {
    name: 'Future Prospect', color: '#0ea5e9', followUpRequired: true, slaHours: 720,
    subStages: [{ name: 'Future Lead' }],
  },
  {
    name: 'Opportunities', color: '#22c55e', followUpRequired: true, slaHours: 48,
    subStages: [
      { name: 'Scheduled for VC' },
      { name: 'Positive Followup' },
      { name: 'Neutral Intent' },
    ],
  },
  {
    name: 'Not Connected', color: '#f59e0b', followUpRequired: true, slaHours: 24,
    subStages: [
      { name: 'DNP', lossCategory: 'contactability' },
      { name: 'DNC', lossCategory: 'contactability', suppressesContact: true },
    ],
  },
  {
    name: 'Ad-Hoc', color: '#64748b', followUpRequired: true,
    subStages: [{ name: 'Ad-Hoc' }],
  },
  {
    name: 'Re-Inquiry', color: '#14b8a6',
    subStages: [{ name: 'Lead Re-Inquired' }],
  },
  {
    name: 'Payment', color: '#a855f7', slaHours: 72,
    subStages: [
      { name: 'Payment Link Sent' },
      { name: 'Successful' },
      { name: 'Failed' },
    ],
  },
  {
    name: 'Converted', color: '#16a34a', noteRequired: true,
    subStages: [
      { name: 'Registered through website' },
      { name: 'Registered pending for loan' },
      { name: 'Full Admission' },
    ],
  },
  {
    name: 'Onboarded', color: '#047857', isDone: true, isEnrollment: true,
    subStages: [{ name: 'Enrolled' }],
  },
  {
    name: 'Negative', color: '#ef4444', noteRequired: true, isDone: true,
    subStages: [
      // contactability failures — a data-quality problem, not a sales problem
      { name: 'Invalid Number', lossCategory: 'contactability', suppressesContact: true },
      { name: 'Wrong Number', lossCategory: 'contactability', suppressesContact: true },
      { name: 'Not in Service', lossCategory: 'contactability', suppressesContact: true },
      { name: 'Never Enquired', lossCategory: 'contactability', suppressesContact: true },
      { name: 'Language Barrier', lossCategory: 'contactability' },
      // qualification failures — a targeting problem
      { name: 'Not Eligible', lossCategory: 'qualification' },
      { name: 'Student', lossCategory: 'qualification' },
      { name: 'Looking for Job/Internship', lossCategory: 'qualification' },
      // genuine losses — a sales and finance problem
      { name: 'Not Interested', lossCategory: 'genuine_loss' },
      { name: 'Financial Issue', lossCategory: 'genuine_loss' },
      { name: 'Parents Denied', lossCategory: 'genuine_loss' },
      { name: 'Lost', lossCategory: 'genuine_loss' },
      // competitive loss — deserves its own bucket
      { name: 'Will Join Another Institute', lossCategory: 'competitive' },
    ],
  },
];

/**
 * `Lost After Registration` lived inside Converted in the old configuration, which
 * double-counted it as both a win and a loss. It moves here as its own terminal stage.
 */
export const EXTRA_STAGES: SeedStage[] = [
  {
    name: 'Lost After Registration', color: '#b91c1c', noteRequired: true, isDone: true,
    subStages: [
      { name: 'Withdrew', lossCategory: 'genuine_loss' },
      { name: 'Refunded', lossCategory: 'genuine_loss' },
    ],
  },
];

export const FIELD_GROUPS = [
  'Personal Information',
  'Contact Information',
  'Educational Information',
  'Additional Information',
  'Important Information',
];

export type SeedField = {
  key: string; label: string; type: string; group: string;
  contexts?: string[];
  isSystem?: boolean;
  piiClass?: 'none' | 'personal' | 'sensitive' | 'financial';
  validation?: Record<string, unknown>;
  active?: boolean;
};

export const FIELDS: SeedField[] = [
  // system
  { key: 'first_name', label: 'First Name', type: 'textbox', group: 'Personal Information', isSystem: true, piiClass: 'personal',
    contexts: ['crm', 'application', 'quick_add', 'public_form'],
    validation: { required: { lead: true, raw: true }, maxLength: 80 } },
  { key: 'last_name', label: 'Last Name', type: 'textbox', group: 'Personal Information', isSystem: true, piiClass: 'personal',
    contexts: ['crm', 'application', 'quick_add', 'public_form'],
    validation: { required: { lead: false, raw: true }, maxLength: 80 } },
  { key: 'email', label: 'Email', type: 'email', group: 'Personal Information', isSystem: true, piiClass: 'personal',
    contexts: ['crm', 'application', 'quick_add', 'public_form'],
    validation: { required: { lead: false, raw: true }, maxLength: 100, customMessage: 'Please enter a valid email address' } },
  { key: 'phone', label: 'Phone', type: 'phone', group: 'Personal Information', isSystem: true, piiClass: 'personal',
    contexts: ['crm', 'application', 'quick_add', 'public_form'],
    validation: { required: { lead: true, raw: true }, minLength: 10, maxLength: 15, customMessage: 'Please enter a valid phone number' } },
  { key: 'taxonomy', label: 'Course Interest', type: 'taxonomy', group: 'Personal Information', isSystem: true,
    contexts: ['crm', 'application', 'quick_add', 'public_form'] },

  // personal
  { key: 'alternate_phone', label: 'Secondary Phone', type: 'phone', group: 'Personal Information', piiClass: 'personal',
    contexts: ['crm', 'application', 'public_form'], validation: { minLength: 10, maxLength: 15 } },
  { key: 'gender', label: 'Gender', type: 'select', group: 'Personal Information', piiClass: 'personal', active: false,
    validation: { options: [
      { value: 'female', label: 'Female' }, { value: 'male', label: 'Male' },
      { value: 'other', label: 'Other' }, { value: 'undisclosed', label: 'Prefer not to say' }] } },
  { key: 'date_of_birth', label: 'Date of Birth', type: 'date', group: 'Personal Information', piiClass: 'personal', active: false,
    validation: { dateRestriction: 'past', dateFormat: 'YYYY-MM-DD', customMessage: 'Date of birth must be a past date' } },
  { key: 'profession', label: 'Profession', type: 'select', group: 'Personal Information',
    validation: { options: [
      { value: 'student', label: 'Student' }, { value: 'working', label: 'Working Professional' },
      { value: 'freelancer', label: 'Freelancer' }, { value: 'between_roles', label: 'Between roles' }],
      feeVariesByThisField: true } },
  { key: 'last_ed_qualification', label: 'Last Ed. Qualification', type: 'textbox', group: 'Personal Information' },

  // questionnaire answers — write-once, as in the original
  { key: 'current_profile', label: 'What is your current profile?', type: 'textbox', group: 'Personal Information',
    validation: { oneTimeEdit: true } },
  { key: 'describes_you_most', label: 'What describes you the most?', type: 'textbox', group: 'Personal Information',
    validation: { oneTimeEdit: true } },
  { key: 'current_ctc', label: 'What is your current CTC?', type: 'number', group: 'Personal Information',
    piiClass: 'financial', validation: { oneTimeEdit: true } },
  { key: 'enrol_timeline', label: 'How soon can you enroll?', type: 'select', group: 'Personal Information',
    validation: { oneTimeEdit: true, options: [
      { value: 'immediately', label: 'Immediately' }, { value: 'within_month', label: 'Within a month' },
      { value: 'one_to_three', label: '1–3 months' }, { value: 'later', label: 'Later' }] } },
  { key: 'platform', label: 'Platform', type: 'textbox', group: 'Personal Information' },

  // contact
  { key: 'location', label: 'Location', type: 'location', group: 'Contact Information', piiClass: 'personal',
    contexts: ['crm', 'application', 'public_form'] },
  { key: 'alternate_email', label: 'Alternate Email', type: 'email', group: 'Contact Information', piiClass: 'personal',
    validation: { maxLength: 100 } },
  { key: 'address', label: 'Address', type: 'textarea', group: 'Contact Information', piiClass: 'personal', active: false,
    validation: { minLength: 5, maxLength: 500 } },
  { key: 'postal_code', label: 'Postal Code', type: 'textbox', group: 'Contact Information', active: false,
    validation: { pattern: '^[0-9]{6}$', minLength: 6, maxLength: 6, customMessage: 'Postal code must be exactly 6 digits' } },
  { key: 'father_name', label: "Father's Name", type: 'textbox', group: 'Contact Information', piiClass: 'sensitive', active: false,
    validation: { pattern: '^[a-zA-Z\\s]+$', minLength: 2, maxLength: 50 } },
  { key: 'mother_name', label: "Mother's Name", type: 'textbox', group: 'Contact Information', piiClass: 'sensitive', active: false,
    validation: { pattern: '^[a-zA-Z\\s]+$', minLength: 2, maxLength: 50 } },
  { key: 'father_mobile', label: "Father's Mobile", type: 'phone', group: 'Contact Information', piiClass: 'sensitive', active: false },
  { key: 'mother_mobile', label: "Mother's Mobile", type: 'phone', group: 'Contact Information', piiClass: 'sensitive', active: false },

  // education
  { key: 'institute_name', label: 'Institute Name', type: 'textbox', group: 'Educational Information' },

  // additional
  { key: 'batch', label: 'Batch', type: 'select', group: 'Additional Information',
    validation: { options: [{ value: 'weekday', label: 'Weekday' }, { value: 'weekend', label: 'Weekend' }] } },
  // was a free-text "Date and Time" in the original, which could not be sorted or filtered
  { key: 'preferred_slot', label: 'Preferred Slot', type: 'date', group: 'Additional Information',
    validation: { dateFormat: 'YYYY-MM-DD' } },
  { key: 'remark', label: 'Remark', type: 'textarea', group: 'Additional Information' },
  // the original had Status-Payment and Payment Status as two separate 2-option dropdowns
  { key: 'payment_status_note', label: 'Payment Status Note', type: 'select', group: 'Important Information',
    validation: { options: [{ value: 'pending', label: 'Pending' }, { value: 'cleared', label: 'Cleared' }],
      feeVariesByThisField: true } },
];

// UTM values are system attribution, not hand-typed custom fields, so they are
// columns on lead_sources rather than entries in this registry.

export const CHANNELS = ['Organic', 'Paid Ads', 'Referrals', 'Offline', 'Inhouse', 'Online', 'Unknown'];

export const SOURCES = [
  { name: 'Website', isPublisher: false },
  { name: 'Add Lead Form', isPublisher: false },
  { name: 'Bulk Upload', isPublisher: false },
  { name: 'Meta', isPublisher: false },
  { name: 'Instagram', isPublisher: false },
  { name: 'Facebook', isPublisher: false },
  { name: 'LinkedIn', isPublisher: false },
  { name: 'Google', isPublisher: false },
  { name: 'WhatsApp', isPublisher: false },
  { name: 'Reference', isPublisher: false },
  { name: 'IVR Incoming', isPublisher: false },
  { name: 'Webinar Registered', isPublisher: false },
  { name: 'Webinar Attended', isPublisher: false },
  { name: 'Webinar Qualified', isPublisher: false },
  { name: 'MentorHub', isPublisher: false },
  { name: 'Indeed', isPublisher: true },
  { name: 'College Dekho', isPublisher: true },
  { name: 'CollegeDunia', isPublisher: true },
  { name: 'Shiksha', isPublisher: true },
  { name: 'Kollege Apply', isPublisher: true },
];

export const MEDIUMS = [
  'Download brochure form', 'Book free consulting call', 'Enrollment form',
  'Inquiry Form', 'Landing Page', 'Webinar Registration', 'Walk-In',
  'IVR Direct', 'Reference', 'Paid Ads', 'Organic Search', 'Unknown',
];

export const TAXONOMY = {
  levels: [
    { ordinal: 1, name: 'Course Type' },
    { ordinal: 2, name: 'Course' },
  ],
  nodes: [
    { name: 'Flagship', code: 'FLAG', children: [
      { name: 'PG Diploma in UI/UX', code: 'PGD-UIUX' },
      { name: 'Advanced Diploma in UI/UX', code: 'ADV-UIUX' },
      { name: 'UI/UX Advanced Certification Program', code: 'UIUX-ACP' },
    ]},
    { name: 'Skill Oriented', code: 'SKILL', children: [
      { name: 'Product Design', code: 'PD' },
      { name: 'Growth Hacker with AI', code: 'GHAI' },
      { name: 'Business Analytics', code: 'BA' },
      { name: 'Personal Branding | Content Creation', code: 'PBCC' },
      { name: 'Agentic AI', code: 'AAI' },
    ]},
  ],
};

/**
 * Scoring catalogue, split into fit and engagement (finding B2).
 * The old model put 42% of the maximum score on source alone — an attribute known
 * before the lead does anything — and called the result a behavioural score.
 */
export const SCORING_RULES = [
  // Fit — known at creation
  { activityKey: 'source_quality', category: 'Source', dimension: 'fit', label: 'Source quality', points: 20, recurrence: 'first_time_only', support: 'tracked', enabled: true },
  { activityKey: 'profession_match', category: 'Profile', dimension: 'fit', label: 'Profession matches target', points: 15, recurrence: 'first_time_only', support: 'tracked', enabled: true },
  { activityKey: 'location_in_catchment', category: 'Profile', dimension: 'fit', label: 'Location in catchment', points: 10, recurrence: 'first_time_only', support: 'tracked', enabled: true },

  // Engagement — behaviour
  { activityKey: 'email_verified', category: 'Verification', dimension: 'engagement', label: 'Email verified', points: 10, recurrence: 'first_time_only', support: 'tracked', enabled: true },
  { activityKey: 'phone_verified', category: 'Verification', dimension: 'engagement', label: 'Phone verified', points: 10, recurrence: 'first_time_only', support: 'tracked', enabled: true },
  { activityKey: 'call_inbound_answered', category: 'Telephony', dimension: 'engagement', label: 'Inbound call answered', points: 15, recurrence: 'every_time', support: 'tracked', enabled: true },
  // The applicant ringing us is intent. Us failing to answer is not — the old model
  // scored a missed inbound the same as an answered one.
  { activityKey: 'call_inbound_missed', category: 'Telephony', dimension: 'engagement', label: 'Inbound call missed by us', points: 15, recurrence: 'every_time', support: 'tracked', enabled: true },
  { activityKey: 'call_outbound_answered', category: 'Telephony', dimension: 'engagement', label: 'Outbound call answered', points: 5, recurrence: 'every_time', support: 'tracked', enabled: true },
  { activityKey: 'whatsapp_inbound_reply', category: 'WhatsApp', dimension: 'engagement', label: 'WhatsApp inbound reply', points: 12, recurrence: 'every_time', support: 'tracked', enabled: true },
  { activityKey: 'whatsapp_read', category: 'WhatsApp', dimension: 'engagement', label: 'WhatsApp read', points: 3, recurrence: 'every_time', support: 'tracked', enabled: true },
  { activityKey: 'whatsapp_unsubscribed', category: 'WhatsApp', dimension: 'engagement', label: 'WhatsApp unsubscribed', points: -25, recurrence: 'first_time_only', support: 'tracked', enabled: true },
  { activityKey: 'email_opened', category: 'Email', dimension: 'engagement', label: 'Email opened', points: 3, recurrence: 'every_time', support: 'tracked', enabled: true },
  { activityKey: 'meeting_completed', category: 'Meetings', dimension: 'engagement', label: 'Meeting completed', points: 20, recurrence: 'every_time', support: 'tracked', enabled: true },
  { activityKey: 'applicant_raised_query', category: 'Engagement', dimension: 'engagement', label: 'Applicant raised a query', points: 8, recurrence: 'every_time', support: 'tracked', enabled: true },
  { activityKey: 'lead_reenquiry', category: 'Engagement', dimension: 'engagement', label: 'Lead re-enquired', points: 20, recurrence: 'every_time', support: 'tracked', enabled: true },
  // Application signals are the strongest predictors of enrolment. The old tenant
  // had all seven of these configured to zero.
  { activityKey: 'application_started', category: 'Application', dimension: 'engagement', label: 'Application started', points: 25, recurrence: 'first_time_only', support: 'tracked', enabled: true },
  { activityKey: 'application_submitted', category: 'Application', dimension: 'engagement', label: 'Application submitted', points: 40, recurrence: 'first_time_only', support: 'tracked', enabled: true },
  { activityKey: 'application_fee_paid', category: 'Application', dimension: 'engagement', label: 'Application fee paid', points: 60, recurrence: 'first_time_only', support: 'tracked', enabled: true },
];

export const PERMISSIONS = [
  ['lead.view', 'lead', 'view', 'See leads'],
  ['lead.create', 'lead', 'create', 'Create leads'],
  ['lead.edit', 'lead', 'edit', 'Edit lead fields'],
  ['lead.reassign', 'lead', 'reassign', 'Change lead owner'],
  ['lead.change_stage', 'lead', 'change_stage', 'Move a lead through the pipeline'],
  ['lead.bulk', 'lead', 'bulk', 'Run bulk actions on leads'],
  ['lead.export', 'lead', 'export', 'Export lead data'],
  ['lead.contact', 'lead', 'contact', 'Call and message leads'],
  ['application.view', 'application', 'view', 'See applications'],
  ['application.manage', 'application', 'manage', 'Manage applications and offers'],
  ['payment.view', 'payment', 'view', 'See payments'],
  ['payment.manage', 'payment', 'manage', 'Create links, record payments'],
  ['report.view', 'report', 'view', 'See reports'],
  ['report.manage', 'report', 'manage', 'Create and share reports'],
  ['config.view', 'config', 'view', 'See configuration'],
  ['config.manage', 'config', 'manage', 'Change configuration'],
  ['user.manage', 'user', 'manage', 'Invite, suspend and assign roles'],
  ['audit.view', 'audit', 'view', 'See the audit trail'],
  ['attachment.download', 'attachment', 'download', 'Download attachments'],
  ['pii.read', 'pii', 'read', 'See full phone and email (otherwise masked)'],
  ['pii.export', 'pii', 'export', 'Include phone and email in exports'],
  ['export.full', 'export', 'full', 'Request a full-database export'],
  ['export.approve', 'export', 'approve', 'Approve a full-database export'],
  ['support.grant', 'support', 'grant', 'Grant time-boxed support or partner access'],
  ['target.manage', 'target', 'manage', 'Set counsellor daily targets'],
  ['report.schedule', 'report', 'schedule', 'Schedule reports by email'],
  ['duplicate.manage', 'duplicate', 'manage', 'Review and merge duplicate leads'],
  ['finance.manage', 'finance', 'manage', 'Work finance cases, loans, drops and refunds'],
  ['consent.manage', 'consent', 'manage', 'Record and withdraw consent'],
  ['intake.manage', 'intake', 'manage', 'Manage intake endpoints and API keys'],
  ['webhook.manage', 'webhook', 'manage', 'Manage outbound webhooks'],
  ['reactivation.manage', 'reactivation', 'manage', 'Plan and run reactivation waves'],
  ['erasure.manage', 'erasure', 'manage', 'Handle erasure requests and retention'],
  ['group.manage', 'group', 'manage', 'Manage teams and groups'],
  ['claims.manage', 'claims', 'manage', 'Edit the banned-claims library'],
  ['session.book', 'session', 'book', 'Book counselling sessions'],
] as const;

export const ROLES = [
  { name: 'Admin', userType: 'internal' as const, scope: 'org' },
  { name: 'Manager', userType: 'internal' as const, scope: 'org' },
  { name: 'Team Leader', userType: 'internal' as const, scope: 'team' },
  { name: 'Counsellor', userType: 'internal' as const, scope: 'own' },
  { name: 'Loan Team', userType: 'internal' as const, scope: 'team' },
  { name: 'Post Sales Team', userType: 'internal' as const, scope: 'team' },
  { name: 'Publisher', userType: 'external' as const, scope: 'own' },
  { name: 'Interviewer', userType: 'external' as const, scope: 'own' },
  { name: 'Floor Controller', userType: 'internal' as const, scope: 'org' },
  { name: 'Finance', userType: 'internal' as const, scope: 'team' },
  { name: 'Marketing', userType: 'internal' as const, scope: 'org' },
  { name: 'External Partner', userType: 'external' as const, scope: 'own' },
];

export const ROLE_PERMISSIONS: Record<string, string[]> = {
  Admin: PERMISSIONS.map((p) => p[0]),
  Manager: ['lead.view', 'lead.create', 'lead.edit', 'lead.reassign', 'lead.change_stage', 'lead.bulk', 'lead.export', 'lead.contact', 'application.view', 'application.manage', 'payment.view', 'report.view', 'report.manage', 'config.view', 'audit.view'],
  'Team Leader': ['lead.view', 'lead.create', 'lead.edit', 'lead.reassign', 'lead.change_stage', 'lead.bulk', 'lead.contact', 'application.view', 'payment.view', 'report.view'],
  Counsellor: ['lead.view', 'lead.create', 'lead.edit', 'lead.change_stage', 'lead.contact', 'application.view', 'payment.view', 'report.view'],
  'Loan Team': ['lead.view', 'lead.contact', 'application.view', 'payment.view', 'payment.manage', 'report.view'],
  'Post Sales Team': ['lead.view', 'lead.contact', 'application.view', 'application.manage', 'payment.view', 'report.view'],
  Publisher: ['lead.view'],
  Interviewer: ['lead.view', 'application.view'],
  'Floor Controller': ['lead.view', 'lead.reassign', 'lead.bulk', 'report.view', 'config.view'],
  Finance: ['lead.view', 'lead.contact', 'payment.view', 'payment.manage', 'finance.manage', 'pii.read', 'report.view', 'lead.export', 'application.view'],
  Marketing: ['lead.view', 'report.view', 'report.manage'],
  'External Partner': ['lead.view', 'lead.edit', 'lead.contact', 'pii.read'],
};
// Extra grants layered on the original role lists (kept separate so the original lists stay readable).
for (const [role, perms] of Object.entries({
  Manager: ['pii.read', 'pii.export', 'target.manage', 'report.schedule', 'duplicate.manage', 'consent.manage', 'reactivation.manage', 'session.book'],
  'Team Leader': ['pii.read', 'target.manage', 'duplicate.manage', 'consent.manage', 'session.book'],
  Counsellor: ['pii.read', 'consent.manage', 'session.book'],
  'Loan Team': ['pii.read', 'finance.manage'],
  'Post Sales Team': ['pii.read'],
} as Record<string, string[]>)) ROLE_PERMISSIONS[role] = [...ROLE_PERMISSIONS[role], ...perms];
