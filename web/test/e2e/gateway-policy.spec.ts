import { clickDisclosure, setControlChecked } from '../controls';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test } from './test';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import { collectConsoleViolations, mockPublicConfig, mockRoleSession } from './support';
import { numberedResponse } from './numbered-fixtures';
import commonEn from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import userEn from '../../src/user/i18n/en.json' with { type: 'json' };

const NOW = 1_800_000_000;
const copy = commonEn.common.failurePolicy;
const source = {
  kind: 'custom',
  connector_type: 'ai-sdk-gateway-v3',
  base_url: 'https://gateway.example.test/api',
};
const handling = {
  state: 'pending',
  revision: '1',
  processed_at: null,
  processed_by_role: null,
  closed_at: null,
  closed_reason: null,
};

for (const [width, theme] of [
  [1440, 'light'],
  [1440, 'dark'],
  [390, 'light'],
  [390, 'dark'],
] as const) {
  test.describe(width + 'px ' + theme, () => {
    for (const role of ['owner', 'admin', 'steward'] as const) {
      test(`${role} saves zero and retains automatic recovery state after reload`, async ({
        page,
      }) => {
        const station = role === 'admin' ? 'admin' : 'user';
        const origin = role === 'admin' ? ADMIN_ORIGIN : USER_ORIGIN;
        const prefix =
          role === 'admin' ? '/admin/api' : role === 'steward' ? '/api/steward' : '/api';
        const violations = collectConsoleViolations(page);
        await page.setViewportSize({ width, height: 900 });
        await page.addInitScript((theme) => {
          localStorage.setItem('nb.lang', 'en');
          localStorage.setItem('nb.theme', theme);
        }, theme);
        await mockPublicConfig(page, station);
        await mockRoleSession(
          page,
          station,
          role === 'steward' ? 'level6' : role === 'owner' ? 'user' : 'admin',
        );
        let threshold = '10';
        let revision = '1';
        const writes: unknown[] = [];
        const testInterruptedRead = width === 390 && theme === 'light' && role === 'admin';
        let interruptKeys = testInterruptedRead;
        const dialogs: string[] = [];
        page.on('dialog', async (dialog) => {
          dialogs.push(dialog.type());
          await dialog.dismiss();
        });
        const key = () => ({
          id: '11',
          endpoint_key_id: '21',
          display_head: 'fixture',
          display_tail: 'key',
          safe_source: source,
          physical_enabled: false,
          charity_state: 'disabled',
          limits: { price: null, calls: null, tokens: null },
          usage: {
            price_used: '0',
            price_inflight: '0',
            calls_used: '0',
            calls_inflight: '0',
            tokens_used: '0',
            tokens_inflight: '0',
          },
          token_reserve: 0,
          expires_at: null,
          failure_disable_threshold: threshold,
          smart_backoff: {
            state: role === 'owner' ? 'waiting' : role === 'admin' ? 'ready' : 'probing',
            reason: 'month_quota',
            source: 'custom_rule',
            retry_at: 1_900_000_000,
          },
          streak: { generation: '4', count: '12', failure_disabled: threshold !== '0' },
          ended_reason: null,
          ...(role === 'owner'
            ? {}
            : {
                binding_count: '0',
                idle: true,
                authorized_expires_at: null,
                safe_note: '',
                max_concurrency: 0,
                max_rpm: 0,
              }),
        });
        const donation = () => ({
          id: '7',
          status: 'approved',
          revision,
          description: 'Gateway policy fixture',
          review_result: { decision: 'approve', reason: '', reviewed_at: NOW },
          keys: [key()],
          created_at: NOW,
          updated_at: NOW,
          ...(role === 'owner'
            ? {}
            : {
                handling,
                owner: { user_id: '42', discord_id: null, display_name: 'Synthetic donor' },
                reviewer: null,
              }),
        });
        const summary = () => {
          const { keys: _keys, ...rest } = donation();
          void _keys;
          return {
            ...rest,
            key_count: '1',
            source_count: '1',
            sources: [source],
            state_counts: {
              available: '0',
              rate_limited: '0',
              pending: '0',
              disabled: '1',
              suspended: '0',
              exhausted: '0',
              expired: '0',
              ended: '0',
            },
          };
        };
        await page.route('**/*', async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.origin !== origin) return route.fallback();
          if (url.pathname === '/api/charity/models')
            return route.fulfill({
              json: {
                state: 'no_models',
                models: [],
                donation_intake: 'closed',
                server_now: NOW,
                ...(url.searchParams.has('page')
                  ? { pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' } }
                  : {}),
              },
            });
          if (!url.pathname.startsWith(prefix + '/donations')) return route.fallback();
          if (request.method() === 'PATCH') {
            expect(url.pathname).toBe(prefix + '/donations/7/keys/11/failure-policy');
            expect(request.headers()['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{22,128}$/);
            const body = request.postDataJSON() as {
              expected_revision: string;
              failure_disable_threshold: string;
            };
            expect(body).toEqual({
              expected_revision: revision,
              failure_disable_threshold: '0',
            });
            writes.push(body);
            threshold = '0';
            revision = '2';
            return route.fulfill({
              json: {
                donation_id: '7',
                donation_key_id: '11',
                failure_disable_threshold: threshold,
                smart_backoff: key().smart_backoff,
                failure_streak: '12',
                failure_disabled: false,
                revision,
              },
            });
          }
          expect(request.method()).toBe('GET');
          if (url.pathname.endsWith('/badge'))
            return route.fulfill({ json: { pending_count: '1', server_now: NOW } });
          if (url.pathname.endsWith('/7/uses'))
            return route.fulfill({ json: numberedResponse([], '1', 100) });
          if (url.pathname.endsWith('/7')) return route.fulfill({ json: donation() });
          if (url.pathname.endsWith('/7/keys') && interruptKeys && writes.length) {
            interruptKeys = false;
            return route.fulfill({
              status: 503,
              json: { error: { code: 'service_unavailable', message: 'Temporarily unavailable' } },
            });
          }
          if (url.pathname.endsWith('/7/keys'))
            return route.fulfill({
              json: numberedResponse(
                [
                  {
                    ...key(),
                    donation_id: '7',
                    key_id: '11',
                    donation_revision: revision,
                    rule_count: '0',
                    rules: [],
                    ...(role === 'owner' ? {} : { handling }),
                  },
                ],
                '1',
                20,
              ),
            });
          return route.fulfill({ json: numberedResponse([summary()], '1', 20) });
        });
        await page.goto(
          origin +
            (role === 'owner'
              ? '/charity?tab=donations'
              : role === 'admin'
                ? '/charity'
                : '/steward?tab=charity'),
        );
        const donationList = role === 'owner' ? page : page.locator('.nb-table tbody');
        await expect(
          donationList.getByText('Gateway policy fixture', { exact: true }),
        ).toBeVisible();
        if (role === 'owner') {
          await page
            .getByRole('link', { name: userEn.user.charity.manageDonation, exact: true })
            .click();
        } else await page.getByRole('button', { name: 'Review', exact: true }).click();
        if (role !== 'owner')
          await clickDisclosure(page.getByText('Failure strategy', { exact: true }));
        const control = page.locator('.failure-policy-control').first();
        await expect(control).toBeVisible();
        const field = control.getByLabel(copy.label);
        const overflow = '1'.repeat(40);
        await field.fill(overflow);
        await expect(field).toHaveValue(overflow);
        await expect(field).toHaveAccessibleDescription(/340282366920938463463374607431768211455/);
        await expect(control.getByRole('button', { name: copy.save, exact: true })).toBeDisabled();
        await field.fill('340282366920938463463374607431768211455');
        await expect(control.getByRole('button', { name: copy.save, exact: true })).toBeEnabled();
        expect(writes).toEqual([]);
        await field.fill('0');
        await expect(control.getByRole('combobox')).toHaveCount(0);
        await expect(
          control.getByText(commonEn.common.smartBackoff.automaticHelp, { exact: true }),
        ).toBeVisible();
        await expect(control.locator('.failure-policy-warning')).toBeVisible();
        await control.getByRole('button', { name: copy.save, exact: true }).click();
        await expect.poll(() => writes.length).toBe(1);
        if (testInterruptedRead) {
          const retry = page.getByRole('button', { name: 'Retry', exact: true });
          await expect(retry).toBeVisible();
          await expect(field).toHaveValue('0');
          await expect(field).toBeDisabled();
          await retry.click();
          await expect(field).toBeEnabled();
          await expect(control.getByRole('button', { name: 'Check again' })).toHaveCount(0);
          expect(writes).toHaveLength(1);
        }
        if (role !== 'owner') {
          const disclosure = page.getByText('Failure strategy', { exact: true });
          await expect(
            control.getByText(copy.saved.replace('{{value}}', '0'), { exact: true }),
          ).toBeAttached();
          if (!(await control.isVisible())) await clickDisclosure(disclosure);
        }
        await expect(
          control.getByText(copy.saved.replace('{{value}}', '0'), { exact: true }),
        ).toBeVisible();
        expect(dialogs).toEqual([]);
        await page.reload();
        if (role !== 'owner')
          await clickDisclosure(page.getByText('Failure strategy', { exact: true }));
        await expect(control).toBeVisible();
        await expect(control.getByLabel(copy.label)).toHaveValue('0');
        await expect(
          page
            .getByText(
              role === 'owner'
                ? commonEn.common.smartBackoff.states.waiting
                : role === 'admin'
                  ? commonEn.common.smartBackoff.states.ready
                  : commonEn.common.smartBackoff.states.probing,
              { exact: true },
            )
            .first(),
        ).toBeVisible();
        await expect(
          page
            .getByText(
              commonEn.common.smartBackoff.reasonSource
                .replace('{{reason}}', commonEn.common.smartBackoff.reasons.month_quota)
                .replace('{{source}}', commonEn.common.smartBackoff.sources.custom_rule),
              { exact: true },
            )
            .first(),
        ).toBeVisible();
        await expect(control.locator('.failure-policy-warning').first()).toBeVisible();
        const policyLayout = await control.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return {
            scroll: element.scrollWidth,
            width: element.clientWidth,
            box: box.width,
            overflow: Array.from(element.querySelectorAll('*'))
              .filter((item) => {
                const child = item.getBoundingClientRect();
                return (
                  child.width > 0 && (child.right > box.right + 0.5 || child.left < box.left - 0.5)
                );
              })
              .map((item) => ({
                tag: item.tagName,
                className: item.className,
                width: item.getBoundingClientRect().width,
                right: item.getBoundingClientRect().right,
                text: item.textContent?.slice(0, 70),
              }))
              .slice(0, 12),
          };
        });
        expect(policyLayout.scroll, JSON.stringify(policyLayout)).toBeLessThanOrEqual(
          policyLayout.width,
        );
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        if (width === 390) {
          const inputBox = await control.getByLabel(copy.label).boundingBox();
          const controlBox = await control.boundingBox();
          expect(inputBox).not.toBeNull();
          expect(controlBox).not.toBeNull();
          expect(inputBox!.width).toBeGreaterThanOrEqual(controlBox!.width - 1);
          expect(inputBox!.height).toBeGreaterThanOrEqual(40);
        }
        if (process.env.NONBIRI_VISUAL_DIR) {
          await mkdir(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
          await control.getByLabel(copy.label).focus();
          await page.screenshot({
            path: resolve(
              process.env.NONBIRI_VISUAL_DIR,
              'backoff-edit-viewport-' + role + '-' + width + '-' + theme + '.png',
            ),
          });
          await control
            .getByRole('button', { name: copy.save, exact: true })
            .scrollIntoViewIfNeeded();
          await page.screenshot({
            path: resolve(
              process.env.NONBIRI_VISUAL_DIR,
              'backoff-save-viewport-' + role + '-' + width + '-' + theme + '.png',
            ),
          });
          await control.screenshot({
            path: resolve(
              process.env.NONBIRI_VISUAL_DIR,
              'failure-policy-' + role + '-' + width + '-' + theme + '.png',
            ),
          });
          await page
            .locator('.smart-backoff-status')
            .first()
            .screenshot({
              path: resolve(
                process.env.NONBIRI_VISUAL_DIR,
                'backoff-status-' + role + '-' + width + '-' + theme + '.png',
              ),
            });
        }
        if (width === 390 && theme === 'light') {
          await page.setViewportSize({ width: 320, height: 568 });
          await page.evaluate(() => {
            document.documentElement.style.fontSize = '32px';
          });
          await expect(control).toBeVisible();
          const enlarged = await control.evaluate((section) => {
            const warning = section.querySelector('.failure-policy-warning')!;
            const targets = [
              document.documentElement,
              document.querySelector('main')!,
              section,
              warning,
              ...document.querySelectorAll(
                'main .nb-table-wrap, main .nb-page-header__actions > .nb-btn',
              ),
              ...section.querySelectorAll('button'),
            ];
            return {
              overflowing: targets
                .filter((el) => el.scrollWidth > el.clientWidth + 1)
                .map((el) => el.className || el.tagName),
              warningWidth: warning.clientWidth / parseFloat(getComputedStyle(warning).fontSize),
            };
          });
          expect(enlarged.overflowing).toEqual([]);
          expect(enlarged.warningWidth).toBeGreaterThan(5);
        }
        if (testInterruptedRead) violations.assertSingleResourceError(503);
        else violations.assertNone();
      });
    }
  });
}

test('Gateway attribution defaults off and uses the normal administrator save flow', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('nb.lang', 'en'));
  await mockPublicConfig(page, 'admin');
  await mockRoleSession(page, 'admin', 'admin');
  const key = 'gateway_user_attribution_enabled';
  let enabled = false;
  let revision = '1';
  const patches: unknown[] = [];
  const label = 'Send Gateway cost attribution';
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== ADMIN_ORIGIN) return route.fallback();
    if (url.pathname === '/admin/api/site-config/catalog')
      return route.fulfill({
        json: {
          data: [
            {
              key,
              group: 'connector',
              type: 'boolean',
              title: { zh: '发送 Gateway 费用归因标签', en: label },
              description: {
                zh: '默认不发送',
                en: 'Off by default. A gateway can link requests for cost attribution.',
              },
              unit: { zh: '无', en: 'none' },
              nullable: false,
              null_writable: false,
              raw_default: false,
              effective_fallback: false,
              minimum: null,
              maximum: null,
              step: null,
              allowed_values: [],
              zero_semantics: { zh: '不发送', en: 'No tag sent' },
              null_semantics: { zh: '不可为空', en: 'Not nullable' },
              empty_semantics: { zh: '不可为空字符串', en: 'No empty string' },
              independent_gates: [],
              write_endpoint: '/admin/api/site-config/' + key,
            },
          ],
        },
      });
    if (url.pathname !== '/admin/api/site-config') return route.fallback();
    if (request.method() === 'GET')
      return route.fulfill({ json: { revision, values: { [key]: enabled } } });
    expect(request.method()).toBe('PATCH');
    const body = request.postDataJSON() as {
      expected_revision: string;
      values: Record<string, boolean>;
    };
    expect(body).toEqual({ expected_revision: revision, values: { [key]: !enabled } });
    patches.push(body);
    enabled = !enabled;
    revision = String(Number(revision) + 1);
    return route.fulfill({ json: { revision, changed_keys: [key] } });
  });
  await page.goto(ADMIN_ORIGIN + '/settings');
  const input = page.getByRole('switch', { name: label, exact: true });
  if (!(await input.isVisible()))
    await page.getByRole('button', { name: 'API format', exact: true }).click();
  await expect(input).not.toBeChecked();
  for (const value of ['true', 'false']) {
    await setControlChecked(input, value === 'true');
    await page.getByRole('button', { name: 'Save all changes' }).click();
    await expect.poll(() => enabled).toBe(value === 'true');
    await page.reload();
    if (!(await input.isVisible()))
      await page.getByRole('button', { name: 'API format', exact: true }).click();
    if (value === 'true') await expect(input).toBeChecked();
    else await expect(input).not.toBeChecked();
  }
  expect(patches).toHaveLength(2);
});
