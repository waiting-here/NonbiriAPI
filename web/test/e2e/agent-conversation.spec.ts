import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './test';
import { clickDisclosure, expectWholeWords, withEnlargedView } from '../controls';
import { ADMIN_ORIGIN, USER_ORIGIN } from './ports';
import { mockPublicConfig, mockRoleSession } from './support';
import type { AgentJob, AgentMessage, AgentPlan, Conversation } from '../../src/shared/agent/api';
import en from '../../src/shared/i18n/common/en.json' with { type: 'json' };
import zh from '../../src/shared/i18n/common/zh.json' with { type: 'json' };

for (const scenario of [
  { role: 'admin', language: 'zh', theme: 'light', width: 390 },
  { role: 'steward', language: 'en', theme: 'dark', width: 360 },
] as const) {
  test(`agent narrow tool details and plan decisions: ${scenario.role}`, async ({ page }) => {
    const station = scenario.role === 'admin' ? 'admin' : 'user';
    const origin = station === 'admin' ? ADMIN_ORIGIN : USER_ORIGIN;
    const root = station === 'admin' ? '/admin/api/ai' : '/api/steward/ai';
    const copy = (scenario.language === 'zh' ? zh : en).common.agent;
    await page.setViewportSize({ width: scenario.width, height: 844 });
    await page.addInitScript(({ language, theme }) => {
      localStorage.setItem('nb.lang', language);
      localStorage.setItem('nb.theme', theme);
    }, scenario);
    await mockPublicConfig(page, station);
    await mockRoleSession(page, station, station === 'admin' ? 'admin' : 'level6');
    const now = 1_800_000_000_000;
    const longModel = 'gateway/model-' + 'long-name-'.repeat(24);
    const upstreamID = 'sample  ' + longModel;
    const messages: AgentMessage[] = [
      {
        id: '1',
        generation: '1',
        active: true,
        role: 'user',
        content: '查看捐赠，更新对话记忆。',
        created_at: now,
      },
      {
        id: '2',
        generation: '1',
        active: true,
        role: 'assistant',
        content: '',
        created_at: now,
        tool_calls: [
          {
            id: 'read-1',
            type: 'function',
            function: { name: 'donations', arguments: JSON.stringify({ query: longModel }) },
          },
        ],
      },
      {
        id: '3',
        generation: '1',
        active: true,
        role: 'tool',
        content: JSON.stringify({ items: [{ id: '42', model: longModel }] }),
        tool_call_id: 'read-1',
        created_at: now,
      },
      {
        id: '4',
        generation: '1',
        active: true,
        role: 'assistant',
        content: '',
        created_at: now,
        tool_calls: [
          {
            id: 'write-1',
            type: 'function',
            function: {
              name: 'edit_memory',
              arguments: JSON.stringify({
                action: 'write',
                kind: 'chat',
                content: 'updated',
                expected_revision: '1',
              }),
            },
          },
        ],
      },
    ];
    const job: AgentJob = {
      id: '9',
      kind: 'chat',
      actor_id: '1',
      actor_role: 'admin',
      actor_label: 'Preview',
      conversation_id: '1',
      generation: '1',
      donation_id: '0',
      state: 'waiting_confirmation',
      request_id: '1',
      error: '',
      created_at: now,
      updated_at: now,
      queue: { length: 0, active: 0, limit: 1, position: 0 },
    };
    const plan: AgentPlan = {
      id: '1',
      job_id: '9',
      state: 'pending',
      tool_call_ids: ['write-1'],
      created_at: now,
      operations: [
        {
          kind: 'memory.edit',
          target_id: 'chat',
          input: { kind: 'chat', content: 'updated', expected_revision: '1' },
        },
      ],
      preview: [
        {
          title: 'Update shared chat memory',
          description: '',
          before: '# 对话记忆\n保留资源编号。',
          after:
            '# 对话记忆\n保留资源编号。\n- 先查看工具回执，再确认操作结果。\n- 模型：' + longModel,
          dangerous: false,
          requires_elevation: false,
        },
      ],
    };
    const data: Conversation = {
      enabled: true,
      id: '1',
      generation: '1',
      messages,
      summary: '',
      plans: [plan],
      has_older: false,
      job,
    };
    const decisions: { approve: boolean; feedback: string }[] = [];
    await page.route('**/*', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === root + '/chat') return route.fulfill({ json: data });
      if (path === root + '/chat/plans/1/decision') {
        const input = route.request().postDataJSON();
        decisions.push(input);
        plan.state = input.approve ? 'approved' : 'rejected';
        plan.result = {
          status: input.approve ? 'completed' : 'rejected',
          feedback: input.feedback,
        };
        data.job = { ...job, state: 'completed' };
        data.messages = [
          ...messages,
          {
            id: '5',
            generation: '1',
            active: true,
            role: 'tool',
            content: JSON.stringify(plan.result),
            tool_call_id: 'write-1',
            created_at: now + 1,
          },
        ];
        return route.fulfill({ json: plan });
      }
      return route.fallback();
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(origin + (station === 'admin' ? '/ai' : '/steward/ai'));
    const fits = async (width: number = scenario.width) => {
      expect(
        await page.evaluate(() => ({
          width: innerWidth,
          scroll: document.documentElement.scrollWidth,
        })),
      ).toEqual({ width, scroll: width });
    };
    const checkMagnified = async () => {
      const original = page.viewportSize()!;
      await page.setViewportSize({ width: 320, height: 844 });
      const zoom = await page.evaluate(() => {
        const before = document.documentElement.style.zoom;
        document.documentElement.style.zoom = '2';
        return before;
      });
      try {
        await fits(320);
        const issues = await page.evaluate(async () => {
          await document.fonts.ready;
          const area =
            document.querySelector('[role="alertdialog"]') ??
            document.querySelector('.agent-workspace')!;
          const controls = area.querySelectorAll<HTMLElement>(
            '.nb-dialog__scroll, .nb-panel, .agent-tool-activity, .agent-tool-title, .agent-tool-status, .agent-number, .nb-badge, .nb-btn, input[readonly]',
          );
          return Array.from(controls)
            .filter((node) => {
              const box = node.getBoundingClientRect();
              return (
                box.width > 0 &&
                (box.left < -1 ||
                  box.right > innerWidth + 1 ||
                  node.scrollWidth > node.clientWidth + 1)
              );
            })
            .map((node) => node.className || node.tagName);
        });
        expect(issues).toEqual([]);
      } finally {
        await page.evaluate((value) => {
          document.documentElement.style.zoom = value;
        }, zoom);
        await page.setViewportSize(original);
      }
    };
    const evidence = async (name: string) => {
      if (!process.env.NONBIRI_VISUAL_DIR) return;
      mkdirSync(process.env.NONBIRI_VISUAL_DIR, { recursive: true });
      await page.screenshot({
        animations: 'disabled',
        path: join(
          process.env.NONBIRI_VISUAL_DIR,
          `agent-${scenario.role}-${scenario.width}-${name}.png`,
        ),
      });
    };
    const readCard = page.locator('.agent-tool-activity').first();
    await expect(readCard).toContainText(copy.activity.states.returned);
    await readCard.scrollIntoViewIfNeeded();
    await fits();
    await evidence('tools');
    const clearButton = page.getByRole('button', { name: copy.clearChat, exact: true });
    expect(
      await clearButton.evaluate((button) => {
        const text = document.createRange();
        text.selectNodeContents(button);
        return new Set(Array.from(text.getClientRects(), (rect) => Math.round(rect.top))).size;
      }),
    ).toBe(1);
    await checkMagnified();
    await readCard.locator('summary').press('Enter');
    await expect(readCard.locator('pre').last()).toContainText(longModel);
    await fits();
    await evidence('tool-detail');
    await readCard.locator('summary').click();
    const pending = page.getByRole('region', { name: copy.plan });
    await expect(pending).toBeVisible();
    await pending.scrollIntoViewIfNeeded();
    await fits();
    await evidence('plan');
    await pending
      .getByRole('textbox', { name: copy.feedback })
      .fill('Please revise this proposal.');
    await pending.getByRole('button', { name: copy.rejectPlan }).click();
    await expect.poll(() => decisions.length).toBe(1);
    expect(decisions[0]).toEqual({ approve: false, feedback: 'Please revise this proposal.' });
    await expect(page.getByRole('button', { name: copy.approvePlan })).toHaveCount(0);
    await expect(page.locator('.agent-tool-activity').last()).toContainText(
      copy.activity.states.rejected,
    );
    await fits();

    // A fresh plan verifies both narrow-screen actions without discarding history.
    plan.state = 'pending';
    plan.result = undefined;
    data.job = job;
    data.messages = messages;
    await page.reload();
    await page.getByRole('button', { name: copy.approvePlan }).click();
    await expect.poll(() => decisions.length).toBe(2);
    expect(decisions[1]).toEqual({ approve: true, feedback: '' });
    await expect(page.locator('.agent-tool-activity').last()).toContainText(
      copy.activity.states.completed,
    );
    const historyPlan = page
      .locator('details')
      .filter({ has: page.locator('summary').filter({ hasText: copy.plan }) })
      .last();
    await historyPlan.locator(':scope > summary').click();
    await expect(historyPlan.getByRole('region', { name: copy.plan })).toBeVisible();
    await fits();
    await evidence('plan-completed');
    await checkMagnified();
    await page.getByRole('textbox', { name: copy.message }).fill('/compact 保留待确认操作');
    await expect(page.getByRole('button', { name: copy.compactNow })).toBeEnabled();
    await fits();
    await evidence('compact-command');

    plan.state = 'pending';
    plan.result = undefined;
    plan.operations = [
      {
        kind: 'charity.binding.apply_preset',
        target_id: '42',
        input: {
          channel_id: 'mch_example',
          expected_channel_revision: '1',
          expected_preset_revision: '1',
          expected_donation_revision: '1',
          models: [{ charity_model_id: '9', expected_binding_revision: '0' }],
        },
      },
    ];
    plan.preview = [
      {
        title: 'Apply preset',
        description: '',
        dangerous: false,
        requires_elevation: false,
        before: JSON.stringify({
          channel: { name: 'Example channel' },
          preset: {
            mappings: [
              {
                upstream_model_id: upstreamID,
                charity_model_id: '9',
                full_name: '[公益]example/model',
              },
            ],
          },
        }),
      },
    ];
    messages[1]!.tool_calls = [
      {
        id: 'read-1',
        type: 'function',
        function: { name: 'charity_binding_presets', arguments: '{"donation_id":"42"}' },
      },
    ];
    messages[3]!.tool_calls = [
      {
        id: 'write-1',
        type: 'function',
        function: {
          name: 'propose_operations',
          arguments: JSON.stringify({ operations: plan.operations }),
        },
      },
    ];
    data.messages = messages;
    data.job = job;
    await page.reload();
    await expect(page.getByText(copy.tools.charity_binding_presets, { exact: true })).toBeVisible();
    const presetPlan = page.getByRole('region', { name: copy.plan });
    await expect(presetPlan).toContainText(copy.operationNames.applyPreset);
    await expect(presetPlan).toContainText(copy.targetDonation.replace('{{id}}', '42'));
    await expect(presetPlan).toContainText(copy.presetSkips);
    await clickDisclosure(
      presetPlan.getByText(copy.presetMappings.replace('{{count}}', '1'), { exact: true }),
    );
    expect(await presetPlan.innerText()).toContain(upstreamID);
    for (const width of [1440, 390]) {
      for (const theme of ['light', 'dark']) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        await presetPlan.scrollIntoViewIfNeeded();
        await fits(width);
        await evidence(`preset-${width}-${theme}`);
      }
    }
    await presetPlan.getByRole('button', { name: copy.approvePlan }).click();
    await expect.poll(() => decisions.length).toBe(3);
    expect(decisions[2]).toEqual({ approve: true, feedback: '' });

    plan.state = 'pending';
    plan.result = undefined;
    const managementInput = {
      route:
        station === 'admin'
          ? 'PATCH /admin/api/site-config/{key}'
          : 'PATCH /api/steward/charity-models/{id}',
      path_params: station === 'admin' ? { key: 'site_name' } : { id: '42' },
      body: { value: longModel, expected_revision: '3' },
    };
    plan.operations = [{ kind: 'management.api', target_id: '', input: managementInput }];
    plan.preview = [
      { title: 'Management request', description: '', dangerous: true, requires_elevation: false },
    ];
    messages[3]!.tool_calls = [
      {
        id: 'write-1',
        type: 'function',
        function: {
          name: 'propose_management_operation',
          arguments: JSON.stringify(managementInput),
        },
      },
    ];
    data.messages = messages;
    data.job = job;
    await page.reload();
    const managementPlan = page.getByRole('region', { name: copy.plan });
    await expect(managementPlan.locator('pre').first()).toContainText(managementInput.route);
    await expect(managementPlan.locator('pre').first()).toContainText(longModel);
    for (const width of [1440, 390]) {
      for (const theme of ['light', 'dark']) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        await managementPlan.scrollIntoViewIfNeeded();
        await fits(width);
        await evidence(`management-${width}-${theme}`);
      }
    }
    await managementPlan.getByRole('button', { name: copy.approvePlan }).click();
    const confirmation = page.getByRole('alertdialog');
    const approveAction = confirmation.getByRole('button', { name: copy.approvePlan });
    await expect(confirmation).toBeVisible();
    await withEnlargedView(page, 320, 'both', async () => {
      const actions = confirmation.locator('.nb-dialog-actions button');
      await expectWholeWords(actions, '[A-Za-z]{3,}|取消|同意执行');
      const cancel = actions.first();
      await cancel.focus();
      await page.keyboard.press('Tab');
      await expect(approveAction).toBeFocused();
      await expect(approveAction).toBeInViewport({ ratio: 0.99 });
      await page.keyboard.press('Shift+Tab');
      await expect(cancel).toBeFocused();
      await expect(cancel).toBeInViewport({ ratio: 0.99 });
    });
    expect(decisions).toHaveLength(3);
    await approveAction.click();
    await expect.poll(() => decisions.length).toBe(4);
    expect(decisions[3]).toEqual({ approve: true, feedback: '' });
    plan.state = 'failed';
    plan.result = { status: 'unknown', retry_automatically: false };
    await page.reload();
    const unknownPlan = page
      .locator('details')
      .filter({ has: page.locator('summary').filter({ hasText: copy.plan }) })
      .last();
    await unknownPlan.locator(':scope > summary').click();
    await expect(unknownPlan.getByText(copy.managementOutcomeUnknown)).toBeVisible();
    await expect(page.getByRole('button', { name: copy.approvePlan })).toHaveCount(0);
    if (station === 'admin') {
      const input = {
        route: 'PUT /admin/api/ai/driver',
        approval_input: 'api_key',
        body: { expected_revision: '3', base_url: 'https://example.invalid/v1' },
      };
      plan.state = 'pending';
      plan.result = undefined;
      plan.operations = [{ kind: 'management.api', target_id: '', input }];
      plan.preview = [
        {
          title: '更新助手驱动',
          approval_destination: 'https://example.invalid/v1',
          description: '',
          dangerous: true,
          requires_elevation: false,
          approval_input: 'api_key',
        },
      ];
      messages[1]!.tool_calls = [
        {
          id: 'read-1',
          type: 'function',
          function: {
            name: 'management_read',
            arguments: JSON.stringify({ route: 'GET /admin/api/logs/export.csv', download: true }),
          },
        },
      ];
      messages[2]!.content = JSON.stringify({
        status: 'ready_to_download',
        download_path: '/admin/api/logs/export.csv?user_id=51',
      });
      messages[3]!.tool_calls = [
        {
          id: 'write-1',
          type: 'function',
          function: { name: 'propose_management_operation', arguments: JSON.stringify(input) },
        },
      ];
      data.messages = messages;
      data.job = job;
      await page.reload();
      const download = page.getByRole('link', { name: copy.downloadExport });
      await expect(download).toHaveAttribute('href', '/admin/api/logs/export.csv?user_id=51');
      await download.scrollIntoViewIfNeeded();
      await evidence('export');
      await page.getByRole('button', { name: copy.approvePlan }).click();
      const dialog = page.getByRole('alertdialog');
      const approve = dialog.getByRole('button', { name: copy.approvePlan });
      await expect(approve).toBeDisabled();
      const key = dialog.getByLabel(copy.approvalInput.api_key);
      await expect(key).toHaveAttribute('type', 'password');
      await expect(dialog.getByText('https://example.invalid/v1', { exact: true })).toBeVisible();
      await clickDisclosure(dialog.getByText(copy.reviewRequest));
      await expect(dialog.locator('pre')).toContainText(input.route);
      await clickDisclosure(dialog.getByText(copy.reviewRequest));
      await key.fill('synthetic-private-value');
      for (const width of [1440, 390]) {
        for (const theme of ['light', 'dark']) {
          await page.setViewportSize({ width, height: 900 });
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          await key.focus();
          await expect(key).toBeInViewport({ ratio: 1 });
          await fits(width);
          await evidence(`private-${width}-${theme}`);
        }
      }
      await approve.click();
      await expect.poll(() => decisions.length).toBe(5);
      expect(decisions[4]).toEqual({
        approve: true,
        feedback: '',
        approval_value: 'synthetic-private-value',
      });
      await expect(dialog).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText('synthetic-private-value');

      plan.state = 'pending';
      plan.result = undefined;
      const protectedInput = {
        route: 'PUT /admin/api/charity-models/{id}/bindings/{bindingId}/request-adaptation',
        path_params: { id: '23', bindingId: '18' },
        approval_input: 'protected_values',
      };
      plan.operations = [{ kind: 'management.api', target_id: '', input: protectedInput }];
      const headers = ['fixed_headers · "X-Token"', 'body_forced · "/data" "/auth/0/token"'];
      plan.preview = [
        {
          title: '更新请求适配',
          description: '',
          dangerous: true,
          requires_elevation: false,
          approval_input: 'protected_values',
          approval_fields: headers,
        },
      ];
      data.job = job;
      data.messages = messages;
      await page.reload();
      await page.getByRole('button', { name: copy.approvePlan }).click();
      await expect(dialog.getByText(/#23.*#18/)).toBeVisible();
      await dialog.getByLabel(headers[1]!).fill('second');
      await expect(approve).toBeDisabled();
      await dialog.getByLabel(headers[0]!).fill('first');
      await fits();
      await evidence('protected');
      await checkMagnified();
      await approve.click();
      await expect.poll(() => decisions.length).toBe(6);
      expect(decisions[5]).toEqual({
        approve: true,
        feedback: '',
        approval_value: '["first","second"]',
      });

      // Device codes are fetched only in the browser, for the matching login.
      let attempt = 'matching';
      let statusReads = 0;
      await page.route('**/admin/api/ai/codex', (route) => {
        statusReads++;
        return route.fulfill({
          json: {
            connected: false,
            revision: '1',
            account_label: '',
            account_id: '',
            expires_at: 0,
            login: {
              id: attempt,
              state: 'pending',
              expires_at: Math.floor(Date.now() / 1000) + 600,
              user_code: 'SAMPLE-CODE',
            },
          },
        });
      });
      messages[1]!.tool_calls = [
        {
          id: 'read-1',
          type: 'function',
          function: {
            name: 'management_read',
            arguments: JSON.stringify({ route: 'GET /admin/api/ai/codex' }),
          },
        },
      ];
      messages[2]!.content = JSON.stringify({
        status_code: 200,
        body: { login: { id: attempt, state: 'pending' } },
      });
      await page.reload();
      const challenge = page.getByText(copy.codex.showCode, { exact: true });
      await expect(challenge).toBeVisible();
      expect(statusReads).toBe(0);
      await clickDisclosure(challenge);
      const code = page.getByLabel(copy.codex.code, { exact: true }).and(page.locator('input'));
      await expect(code).toHaveValue('SAMPLE-CODE');
      await expect(page.getByRole('link', { name: copy.codex.openOfficial })).toHaveAttribute(
        'href',
        'https://auth.openai.com/codex/device',
      );
      await code.scrollIntoViewIfNeeded();
      await fits();
      await evidence('device');
      await checkMagnified();
      await clickDisclosure(challenge);
      await expect(code).toHaveCount(0);
      attempt = 'other';
      await clickDisclosure(challenge);
      await expect(page.getByText(copy.codex.attemptEnded)).toBeVisible();
      await expect(code).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });
}
