import { boolean, index, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { ApplicationStatusSchema, CampaignModeSchema, ComplianceTierSchema } from '@applyer/shared';

export const applicationStatus = pgEnum('application_status', ApplicationStatusSchema.options as [string, ...string[]]);
export const complianceTier = pgEnum('compliance_tier', ComplianceTierSchema.options as [string, ...string[]]);
export const campaignMode = pgEnum('campaign_mode', CampaignModeSchema.options as [string, ...string[]]);
export const eventActor = pgEnum('event_actor', ['system', 'agent', 'user']);

export const users = pgTable('users', {
  id: uuid('id').primaryKey(),
  email: text('email').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export const campaigns = pgTable('campaigns', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  mode: campaignMode('mode').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [index('campaign_user_idx').on(table.userId)]);
export const applications = pgTable('applications', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id),
  campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
  canonicalJobUrl: text('canonical_job_url').notNull(),
  companyDomain: text('company_domain').notNull(),
  normalizedTitle: text('normalized_title').notNull(),
  resumeVersionId: uuid('resume_version_id').notNull(),
  tier: complianceTier('tier').notNull(),
  status: applicationStatus('status').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex('applications_idempotency_key_unique').on(table.idempotencyKey),
  index('applications_duplicate_lookup_idx').on(table.userId, table.companyDomain, table.normalizedTitle, table.createdAt),
  index('applications_campaign_status_idx').on(table.campaignId, table.status),
]);
export const submissionEvidence = pgTable('submission_evidence', {
  id: uuid('id').primaryKey(),
  applicationId: uuid('application_id').notNull().references(() => applications.id),
  kind: text('kind').notNull(),
  payload: jsonb('payload').notNull(),
  isMachineProof: boolean('is_machine_proof').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [index('submission_evidence_application_idx').on(table.applicationId)]);
export const applicationEvents = pgTable('application_events', {
  id: uuid('id').primaryKey(),
  applicationId: uuid('application_id').notNull().references(() => applications.id),
  fromStatus: applicationStatus('from_status'),
  toStatus: applicationStatus('to_status').notNull(),
  actor: eventActor('actor').notNull(),
  reason: text('reason').notNull(),
  traceId: text('trace_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [index('application_events_trace_idx').on(table.traceId), index('application_events_application_idx').on(table.applicationId)]);
export const policyAudit = pgTable('policy_audit', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id),
  campaignId: uuid('campaign_id').notNull().references(() => campaigns.id),
  action: text('action').notNull(),
  tier: complianceTier('tier').notNull(),
  mode: campaignMode('mode').notNull(),
  allowed: boolean('allowed').notNull(),
  reason: text('reason').notNull(),
  traceId: text('trace_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [index('policy_audit_campaign_idx').on(table.campaignId), index('policy_audit_trace_idx').on(table.traceId)]);
