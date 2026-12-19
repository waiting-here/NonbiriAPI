import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';
import audit from './playwright.audit.config';

process.env.NONBIRI_MANAGEMENT_BROWSER = '1';
process.env.NONBIRI_DONATION_CONTEXT_BROWSER = '1';
process.env.NONBIRI_DONATION_HANDLING_BROWSER = '1';
process.env.NONBIRI_REQUEST_REJECTIONS_BROWSER = '1';
process.env.NONBIRI_AUDIT_BROWSER_STATE = resolve('test-results/management/state.json');

export default defineConfig({
  ...audit,
  testMatch: [
    'account-export.spec.ts',
    'bluewhale.spec.ts',
    'account-mfa.spec.ts',
    'management.spec.ts',
    'agent-management.spec.ts',
    'browser-associations.spec.ts',
    'steward-permissions.spec.ts',
    'inference-configuration.spec.ts',
    'moderation.spec.ts',
    'directory-controls.spec.ts',
    'operation-controls.spec.ts',
    'discovery-errors.spec.ts',
    'discovery-logs.spec.ts',
    'smart-backoff.spec.ts',
    'resource-health.spec.ts',
    'shared-credential-deletion.spec.ts',
    'donation-compatibility.spec.ts',
    'donation-context.spec.ts',
    'donation-recovery.spec.ts',
    'recurring-discounts.spec.ts',
    'model-quotas.spec.ts',
    'key-queue.spec.ts',
    'request-rejections.spec.ts',
    'failure-trace.spec.ts',
    'charity-binding-batch.spec.ts',
    'connection-experience.spec.ts',
    'closeout-controls.spec.ts',
    'frontend-layout.spec.ts',
    'log-search.spec.ts',
  ],
  outputDir: 'test-results/management/browser',
});
