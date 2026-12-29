import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DisplayTimeContext } from '@shared/components/timeContextValue';
import { ApiError } from '@shared/query/http';
import { IndependentDiagnostics } from './IndependentDiagnostics';
import {
  decodeIndependentDetail,
  decodeIndependentPage,
  syntheticImageMIME,
} from './independentApi';
const request = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@shared/query/http', async (original) => ({
  ...(await original<typeof import('@shared/query/http')>()),
  apiFetch: request.apiFetch,
}));
vi.mock('react-i18next', async () => {
  const { default: copy } = await import('@shared/i18n/common/en.json');
  return {
    useTranslation: () => ({
      i18n: { resolvedLanguage: 'en' },
      t: (key: string, values?: Record<string, unknown>) => {
        const text = key
          .split('.')
          .reduce<unknown>((value, part) => (value as Record<string, unknown>)?.[part], copy);
        return typeof text === 'string'
          ? text.replace(/{{([a-z]+)}}/g, (_, name: string) => String(values?.[name] ?? ''))
          : key;
      },
    }),
  };
});
afterEach(() => request.apiFetch.mockReset());
function entry(id = '3', body = '<script>untrusted</script>') {
  return {
    id,
    kind: 'image_task',
    subject_id: 'img_AAAAAAAAAAAAAAAAAAAAAA',
    user_id: '17',
    attempt_seq: 3,
    event_seq: 1,
    http_status: 503,
    content_type: 'text/html',
    bytes_saved: new TextEncoder().encode(body).length,
    truncated: false,
    save_state: 'saved',
    created_at: 1800000000,
    expires_at: 1802592000,
    synthetic: false,
  };
}
function page(data = [entry()], next_before: string | null = null) {
  return { data, next_before, from: 1800000001 - 86400, to: 1800000001 };
}
function diagnosticTitle(pattern: RegExp) {
  return (_: string, node: Element | null) =>
    node?.tagName === 'SUMMARY' && pattern.test(node.textContent ?? '');
}
describe('independent management diagnostics', () => {
  it('distinguishes failures in the same minute using the station time and seconds', async () => {
    const events = [53, 35].map((seconds, index) => ({
      ...entry(String(3 - index)),
      kind: 'model_discovery',
      subject_id: 'req_' + (index ? 'B' : 'A').repeat(21) + 'A',
      created_at: 1_800_000_000 + seconds,
      http_status: 429,
    }));
    request.apiFetch.mockResolvedValueOnce({
      ...page(events),
      from: 1_800_000_060 - 86400,
      to: 1_800_000_060,
    });
    render(
      <DisplayTimeContext.Provider value={{ mode: 'site', offset_minutes: 345 }}>
        <IndependentDiagnostics role="steward" accountId="a" scopeReady />
      </DisplayTimeContext.Provider>,
    );
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'model_discovery' } });
    const first = (await screen.findByText(/req_AAAA/)).closest('summary');
    const second = screen.getByText(/req_BBBB/).closest('summary');
    expect(first).toHaveTextContent(/(?:01|13):45:53.*HTTP 429/);
    expect(second).toHaveTextContent(/(?:01|13):45:35.*HTTP 429/);
    expect(request.apiFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['unavailable', 'read_failure', 'The upstream body could not be read.'],
    ['unavailable', 'storage_failure', 'The body was read but could not be stored.'],
    [
      'capacity_exhausted',
      undefined,
      'Raw body was not saved because the storage budget was full.',
    ],
  ] as const)(
    'explains %s / %s once before and after loading source',
    async (state, reason, note) => {
      const missing = {
        ...entry('3', ''),
        save_state: state,
        failure_reason: reason,
        kind: 'model_discovery',
        subject_id: 'req_AAAAAAAAAAAAAAAAAAAAAA',
      };
      request.apiFetch.mockResolvedValueOnce(page([missing])).mockResolvedValueOnce({
        item: missing,
        body: { ...missing, encoding: 'utf-8', body: '' },
        source: { effective_ip: '192.0.2.17', ip_quality: 'direct_peer' },
      });
      render(<IndependentDiagnostics role="admin" accountId="a" scopeReady storage />);
      fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      fireEvent.click(await screen.findByText(/req_AAAA/));
      expect(screen.getByText(note)).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Load error details and source' }));
      expect(await screen.findByText('192.0.2.17')).toBeVisible();
      expect(screen.getByText(note)).toBeVisible();
      expect(screen.queryByText(/No structured failure details/)).toBeNull();
      expect(request.apiFetch).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['admin', 'steward'] as const)(
    'explains a reported gateway limit only after %s loads the discovery body',
    async (role) => {
      const raw = JSON.stringify({
        type: 'https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1015/',
        status: 429,
        error_code: 1015,
        error_name: 'rate_limited',
        retryable: true,
        retry_after: 37,
        detail: '<a href="https://example.invalid">example</a>',
      });
      const item = {
        ...entry('7', raw),
        kind: 'model_discovery',
        subject_id: 'req_AAAAAAAAAAAAAAAAAAAAAA',
        http_status: 429,
        content_type: 'application/problem+json; charset=utf-8',
      };
      request.apiFetch
        .mockResolvedValueOnce(page([item]))
        .mockResolvedValueOnce({
          item,
          body: { ...item, encoding: 'utf-8', body: raw, ipv4_redacted: role === 'steward' },
          source: null,
        })
        .mockRejectedValueOnce(new ApiError('forbidden', 'Access changed', 403));
      render(<IndependentDiagnostics role={role} accountId="a" scopeReady />);
      fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      fireEvent.click(await screen.findByText(/req_AAAA/));
      expect(screen.queryByText(/Cloudflare rate limiting/)).toBeNull();
      expect(request.apiFetch).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Load error details and source' }));
      const hint = await screen.findByText(/Cloudflare rate limiting \(1015\).*37 s/);
      expect(hint).not.toHaveTextContent(/example/);
      expect(screen.getByText(raw)).toBeVisible();
      expect(screen.queryByRole('link', { name: 'example' })).toBeNull();
      expect(request.apiFetch).toHaveBeenCalledTimes(2);
      fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      await screen.findByRole('alert');
      expect(screen.queryByText(/Cloudflare rate limiting/)).toBeNull();
      expect(screen.queryByText(raw)).toBeNull();
    },
  );

  it('shows a saved body without implying the diagnostic is missing', async () => {
    const saved = entry('7', 'Example response');
    request.apiFetch.mockResolvedValueOnce(page([saved])).mockResolvedValueOnce({
      item: saved,
      body: { ...saved, encoding: 'utf-8', body: 'Example response' },
      source: null,
    });
    render(<IndependentDiagnostics role="steward" accountId="a" scopeReady />);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByText(/img_AAAA/));
    fireEvent.click(screen.getByRole('button', { name: 'Load error details and source' }));
    expect(await screen.findByText('Example response')).toBeVisible();
    expect(screen.queryByText(/No structured failure details/)).toBeNull();
  });

  it('uses the visible identifiers when changing a category, reason or period', async () => {
    request.apiFetch.mockResolvedValue(page([]));
    render(<IndependentDiagnostics role="steward" accountId="a" scopeReady storage />);
    const change = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const params = () =>
      new URL(request.apiFetch.mock.calls.at(-1)![0], 'https://example.test').searchParams;
    change('User ID', ' 9223372036854775807 ');
    change('Request, task or operation ID', '  op_AAAAAAAAAAAAAAAAAAAAAA ');
    change('Category', 'image_discovery');
    await screen.findByText('No matching diagnostics.');
    expect(params().get('user_id')).toBe('9223372036854775807');
    expect(params().get('subject_id')).toBe('op_AAAAAAAAAAAAAAAAAAAAAA');
    change('User ID', '34');
    change('Reason', 'capacity_exhausted');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled());
    expect(params().get('user_id')).toBe('34');
    expect(params().get('storage')).toBe('capacity_exhausted');
    change('User ID', '');
    change('Request, task or operation ID', '');
    change('Period', '168');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled());
    expect(params().has('user_id')).toBe(false);
    expect(params().has('subject_id')).toBe(false);
    expect(params().get('lookback_hours')).toBe('168');
  });
  it('keeps invalid identifiers editable without searching another account and resets safely', async () => {
    request.apiFetch.mockResolvedValue(page([]));
    render(<IndependentDiagnostics role="admin" accountId="a" scopeReady />);
    const user = screen.getByLabelText('User ID');
    const subject = screen.getByLabelText('Request, task or operation ID');
    const search = screen.getByRole('button', { name: 'Search' });
    expect(user).not.toHaveAttribute('maxlength');
    expect(subject).not.toHaveAttribute('maxlength');
    for (const value of ['0', '01', '9223372036854775808', '12345678901234567890']) {
      fireEvent.change(user, { target: { value } });
      expect(user).toHaveValue(value);
      expect(user).toHaveAttribute('aria-invalid', 'true');
      expect(search).toBeDisabled();
    }
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '168' } });
    fireEvent.change(user, { target: { value: '102' } });
    for (const value of ['req_AAAAAAAAAAAAAAAAAAAAAA X', 'img_AAAAAAAAAAAAAAAAAAAAAB', 'op_1']) {
      fireEvent.change(subject, { target: { value } });
      expect(subject).toHaveValue(value);
      expect(subject).toHaveAttribute('aria-invalid', 'true');
      expect(search).toBeDisabled();
    }
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'model_discovery' } });
    expect(request.apiFetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await screen.findByText('No matching diagnostics.');
    expect(user).toHaveValue('');
    expect(subject).toHaveValue('');
    const url = new URL(request.apiFetch.mock.calls[0][0], 'https://example.test');
    expect(url.searchParams.has('subject_id')).toBe(false);
    expect(url.searchParams.has('user_id')).toBe(false);
    expect(url.searchParams.get('lookback_hours')).toBe('24');
  });
  it('remembers the resolved window and ignores a late result for a different period', async () => {
    const remember = vi.fn();
    let release!: (value: unknown) => void;
    request.apiFetch
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValue({ ...page(), from: 1800000001 - 7 * 86400 });
    const view = render(
      <IndependentDiagnostics role="admin" accountId="a" scopeReady remember={remember} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '168' } });
    await screen.findByText(diagnosticTitle(/img_AAAAA.*Attempt 3/));
    await act(async () => release(page([])));
    expect(screen.queryByText('No matching diagnostics.')).toBeNull();
    const saved = remember.mock.lastCall![0];
    expect(saved.filter.from).toBe(1800000001 - 7 * 86400);
    expect(saved.filter.lookback_hours).toBeUndefined();
    view.unmount();
    render(<IndependentDiagnostics role="admin" accountId="a" scopeReady initialQuery={saved} />);
    await screen.findByText(diagnosticTitle(/img_AAAAA.*Attempt 3/));
    expect(screen.getByLabelText('Period')).toHaveValue('168');
    const url = new URL(request.apiFetch.mock.lastCall![0], 'https://example.test');
    expect(url.searchParams.get('to')).toBe('1800000001');
    expect(url.searchParams.get('from')).toBe(String(saved.filter.from));
    expect(url.searchParams.has('lookback_hours')).toBe(false);
  });
  it('filters missing API bodies and keeps failure reasons separate', async () => {
    const missing = {
      ...entry('3', ''),
      kind: 'api_request',
      subject_id: 'req_AAAAAAAAAAAAAAAAAAAAAA',
      save_state: 'unavailable',
      failure_reason: 'read_failure',
    };
    request.apiFetch.mockResolvedValueOnce(page([missing]));
    render(<IndependentDiagnostics role="admin" accountId="a" scopeReady storage />);
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'read_failure' } });
    expect(await screen.findByText('The upstream body could not be read.')).toBeInTheDocument();
    const url = new URL(request.apiFetch.mock.calls[0][0], 'https://example.test');
    expect(url.searchParams.get('storage')).toBe('read_failure');
    expect(url.searchParams.get('lookback_hours')).toBe('720');
    expect(url.searchParams.has('from')).toBe(false);
    expect(url.searchParams.has('to')).toBe(false);
    expect(screen.getByText(/API requests.*req_AAAAA/)).toBeInTheDocument();
  });
  it('loads bodies lazily, keeps external text inert and resets on account changes', async () => {
    const metadata = entry();
    request.apiFetch.mockResolvedValueOnce(page()).mockResolvedValueOnce({
      item: metadata,
      error_diagnostics: {
        category: 'network',
        phase: 'read_response',
        code: 'connection_reset',
        causes: [null],
        upstream_status: 200,
        protocol_complete: false,
      },
      body: { ...metadata, encoding: 'utf-8', body: '<script>untrusted</script>' },
      source: {
        effective_ip: '192.0.2.17',
        ip_quality: 'direct_peer',
        user_agent: '<img src=x>',
        quality: { referer: { invalid: true }, user_agent: { multiple: true } },
      },
    });
    const view = render(<IndependentDiagnostics role="admin" accountId="a" scopeReady />);
    expect(request.apiFetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    const summary = await screen.findByText(diagnosticTitle(/img_AAAAA.*Attempt 3/));
    expect(request.apiFetch).toHaveBeenCalledTimes(1);
    fireEvent.click(summary);
    fireEvent.click(screen.getByRole('button', { name: 'Load error details and source' }));
    expect(await screen.findByText('<script>untrusted</script>')).toBeInTheDocument();
    expect(screen.getByText('<img src=x>')).toBeInTheDocument();
    expect(screen.getByText('Direct connection address')).toBeVisible();
    expect(screen.getByText('Referer').nextElementSibling).toHaveTextContent('Invalid format');
    expect(screen.getByText('User-Agent').nextElementSibling).toHaveTextContent('Multiple values');
    expect(screen.queryByText(/"multiple":true/)).toBeNull();
    expect(screen.getByText('The peer reset the connection')).toBeVisible();
    expect(screen.getByText('Completion was not confirmed')).toBeVisible();
    fireEvent.click(screen.getByText('Technical evidence'));
    expect(screen.getByText(/Some diagnostic items were unreadable/)).toBeVisible();
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelector('img')).toBeNull();
    view.rerender(<IndependentDiagnostics role="admin" accountId="b" scopeReady />);
    expect(screen.queryByText('<script>untrusted</script>')).toBeNull();
    expect(screen.queryByText('<img src=x>')).toBeNull();
    expect(screen.queryByText('Invalid format')).toBeNull();
    expect(request.apiFetch).toHaveBeenCalledTimes(2);
    view.rerender(<IndependentDiagnostics role="admin" accountId="b" scopeReady={false} />);
    expect(screen.queryByRole('button', { name: 'Search' })).toBeNull();
  });
  it('labels omitted, truncated and synthetic details without calling a summary original', async () => {
    const text =
      '{"category":"image_response_omitted","reason":"invalid_response","original_body_saved":false}';
    const synthetic = { ...entry('3', text), content_type: syntheticImageMIME, synthetic: true };
    const omitted = { ...entry('2'), save_state: 'capacity_exhausted', bytes_saved: 0 };
    const truncated = { ...entry('1'), truncated: true };
    request.apiFetch
      .mockResolvedValueOnce(page([synthetic, omitted, truncated]))
      .mockResolvedValueOnce({
        item: synthetic,
        body: { ...synthetic, encoding: 'utf-8', body: text },
        source: null,
      });
    render(<IndependentDiagnostics role="steward" accountId={6} scopeReady />);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText(/storage budget was full/)).toBeInTheDocument();
    expect(screen.getByText(/truncated$/)).toBeInTheDocument();
    fireEvent.click(screen.getByText(/safe diagnostic$/));
    fireEvent.click(screen.getByRole('button', { name: 'Load safe diagnostic and source' }));
    expect(
      await screen.findByText('Diagnostic summary generated by this site.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download diagnostic summary' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download original' })).toBeNull();
    expect(String(request.apiFetch.mock.calls[0][0])).toContain('/api/steward/diagnostics?');
  });
  it('returns through visited pages with the applied filter and time window', async () => {
    request.apiFetch
      .mockResolvedValueOnce(page([entry('5')], '5'))
      .mockResolvedValueOnce(page([entry('4')], '4'))
      .mockResolvedValueOnce(page([entry('3')]))
      .mockResolvedValueOnce(page([entry('4')], '4'))
      .mockResolvedValueOnce(page([entry('5')], '5'));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_001_000);
    render(<IndependentDiagnostics role="admin" accountId="a" scopeReady />);
    fireEvent.change(screen.getByLabelText('User ID'), { target: { value: '17' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('Page 1');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
    const first = new URL(String(request.apiFetch.mock.calls[0][0]), 'https://example.invalid');
    clock.mockReturnValue(1_800_000_061_000);
    fireEvent.change(screen.getByLabelText('User ID'), { target: { value: '99' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
    expect(screen.getByText('Page 2')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled());
    expect(screen.getByText('Page 3')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
    expect(screen.getByText('Page 2')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
    expect(screen.getByText('Page 1')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getAllByText(diagnosticTitle(/img_AAAAA.*Attempt 3/))).toHaveLength(1);
    expect(request.apiFetch).toHaveBeenCalledTimes(5);
    const queries = request.apiFetch.mock.calls.map(
      ([url]) => new URL(String(url), 'https://example.invalid').searchParams,
    );
    expect(queries.map((query) => query.get('before'))).toEqual([null, '5', '4', '5', null]);
    expect(first.searchParams.get('lookback_hours')).toBe('24');
    expect(first.searchParams.get('user_id')).toBe('17');
    for (const query of queries.slice(1)) {
      expect(query.get('user_id')).toBe('17');
      expect(query.has('lookback_hours')).toBe(false);
      expect(query.get('from')).toBe(String(page().from));
      expect(query.get('to')).toBe(String(page().to));
    }
    expect(screen.getByText('These results still use the previous filters.')).toBeVisible();
  });
  it('resets visited pages when category, period or submitted filters change', async () => {
    request.apiFetch.mockResolvedValue(page([entry('3')], '3'));
    render(<IndependentDiagnostics role="admin" accountId="a" scopeReady />);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
    const openNext = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
      expect(screen.getByText('Page 2')).toBeVisible();
    };
    const expectFirst = async () => {
      await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
      expect(screen.getByText('Page 1')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
      return new URL(String(request.apiFetch.mock.calls.at(-1)![0]), 'https://example.invalid')
        .searchParams;
    };
    await openNext();
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'model_discovery' } });
    expect((await expectFirst()).get('kind')).toBe('model_discovery');
    await openNext();
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '168' } });
    const period = await expectFirst();
    expect(period.get('before')).toBeNull();
    expect(period.get('lookback_hours')).toBe('168');
    await openNext();
    fireEvent.change(screen.getByLabelText('User ID'), { target: { value: '99' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect((await expectFirst()).get('user_id')).toBe('99');
    await openNext();
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    const reset = await expectFirst();
    expect(reset.get('kind')).toBe('all');
    expect(reset.get('user_id')).toBeNull();
    expect(reset.get('before')).toBeNull();
  });
  it('can retry the same failed page or return from a later failed page', async () => {
    let resolve!: (value: unknown) => void;
    const pending = new Promise((done) => {
      resolve = done;
    });
    request.apiFetch
      .mockResolvedValueOnce(page([entry('5')], '5'))
      .mockRejectedValueOnce(new ApiError('service_unavailable', 'Try again', 503))
      .mockReturnValueOnce(pending)
      .mockRejectedValueOnce(new ApiError('service_unavailable', 'Try again', 503))
      .mockResolvedValueOnce(page([entry('4')], '4'));
    render(<IndependentDiagnostics role="admin" accountId="a" scopeReady />);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('alert');
    expect(screen.getByText('Page 2')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();
    expect(screen.queryByText(diagnosticTitle(/img_AAAAA.*Attempt 3/))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    resolve(page([entry('4')], '4'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
    expect(request.apiFetch.mock.calls[2][0]).toBe(request.apiFetch.mock.calls[1][0]);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('alert');
    expect(screen.getByText('Page 3')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
    expect(screen.getByText('Page 2')).toBeVisible();
    const returned = new URL(String(request.apiFetch.mock.calls[4][0]), 'https://example.invalid');
    expect(returned.searchParams.get('before')).toBe('5');
  });
  it('drops visited cursors when list permissions are lost', async () => {
    request.apiFetch
      .mockResolvedValueOnce(page([entry('5')], '5'))
      .mockResolvedValueOnce(page([entry('4')], '4'))
      .mockRejectedValueOnce(new ApiError('forbidden', 'Access changed', 403))
      .mockResolvedValueOnce(page());
    render(<IndependentDiagnostics role="steward" accountId={6} scopeReady />);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByText(diagnosticTitle(/img_AAAAA.*Attempt 3/))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(diagnosticTitle(/img_AAAAA.*Attempt 3/));
    const restarted = new URL(String(request.apiFetch.mock.calls[3][0]), 'https://example.invalid');
    expect(restarted.searchParams.get('before')).toBeNull();
  });
  it('removes previously loaded sensitive text after a rejected list refresh', async () => {
    const metadata = entry();
    request.apiFetch
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce({
        item: metadata,
        body: { ...metadata, encoding: 'utf-8', body: '<script>untrusted</script>' },
        source: null,
      })
      .mockRejectedValueOnce(new ApiError('forbidden', 'Access changed', 403));
    render(<IndependentDiagnostics role="admin" accountId="a" scopeReady />);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByText(diagnosticTitle(/img_AAAAA.*Attempt 3/)));
    fireEvent.click(screen.getByRole('button', { name: 'Load error details and source' }));
    await screen.findByText('<script>untrusted</script>');
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByRole('alert');
    expect(screen.queryByText('<script>untrusted</script>')).toBeNull();
  });
  it('clears all loaded bodies after a detail read fails', async () => {
    const first = entry('3');
    const second = entry('2');
    request.apiFetch
      .mockResolvedValueOnce(page([first, second]))
      .mockResolvedValueOnce({
        item: first,
        body: { ...first, encoding: 'utf-8', body: '<script>untrusted</script>' },
        source: null,
      })
      .mockRejectedValueOnce(new ApiError('forbidden', 'Access changed', 403));
    render(<IndependentDiagnostics role="admin" accountId="a" scopeReady />);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() =>
      expect(screen.getAllByText(diagnosticTitle(/img_AAAAA.*Attempt 3/))).toHaveLength(2),
    );
    fireEvent.click(screen.getAllByText(diagnosticTitle(/img_AAAAA.*Attempt 3/))[0]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Load error details and source' })[0]);
    expect(await screen.findByText('<script>untrusted</script>')).toBeInTheDocument();
    fireEvent.click(screen.getAllByText(diagnosticTitle(/img_AAAAA.*Attempt 3/))[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Load error details and source' }));
    await screen.findByRole('alert');
    expect(screen.queryByText('<script>untrusted</script>')).toBeNull();
    expect(screen.queryByText(diagnosticTitle(/img_AAAAA.*Attempt 3/))).toBeNull();
  });
  it('shows the saved dispatch only in detail and labels historical omissions', async () => {
    const current = {
      ...entry('3', 'failure'),
      kind: 'image_discovery',
      subject_id: 'op_AAAAAAAAAAAAAAAAAAAAAA',
      dispatch: {
        method: 'GET',
        url: 'https://sent.example.invalid/models?revision=1',
        request_body: '',
        content_type: '',
        dispatched_at: 1800000000,
      },
    };
    const historical = {
      ...entry('2', 'failure'),
      kind: 'image_discovery',
      subject_id: `op_${'B'.repeat(21)}A`,
    };
    request.apiFetch
      .mockResolvedValueOnce(page([current, historical]))
      .mockResolvedValueOnce({
        item: current,
        body: { ...current, encoding: 'utf-8', body: 'failure' },
        source: null,
      })
      .mockResolvedValueOnce({
        item: historical,
        body: { ...historical, encoding: 'utf-8', body: 'failure' },
        source: null,
      });
    render(<IndependentDiagnostics role="admin" accountId="a" scopeReady />);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByText(diagnosticTitle(/op_AAAAA.*Attempt 3/)));
    expect(screen.queryByText('https://sent.example.invalid/models?revision=1')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Load error details and source' })[0]);
    expect(
      await screen.findByText('https://sent.example.invalid/models?revision=1'),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { name: 'Actual upstream dispatch' })).toHaveLength(1);
    expect(screen.getByText('Empty (GET request)')).toBeInTheDocument();
    fireEvent.click(screen.getByText(diagnosticTitle(/op_BBBBB.*Attempt 3/)));
    fireEvent.click(screen.getAllByRole('button', { name: 'Load error details and source' })[0]);
    expect(
      await screen.findByText('The actual upstream dispatch was not recorded for this operation.'),
    ).toBeInTheDocument();
  });
  it('rejects oversized pages, invalid cursor ordering and foreign roots', () => {
    expect(() => decodeIndependentPage(page(Array.from({ length: 21 }, () => entry())))).toThrow();
    expect(() => decodeIndependentPage(page([entry('2'), entry('3')]))).toThrow();
    expect(() =>
      decodeIndependentPage(page([{ ...entry(), subject_id: 'op_AAAAAAAAAAAAAAAAAAAAAA' }])),
    ).toThrow();
    expect(() => decodeIndependentPage(page([entry()], '9223372036854775808'))).toThrow();
    const metadata = entry();
    const redacted = decodeIndependentDetail({
      item: metadata,
      body: { ...metadata, encoding: 'utf-8', body: '[redacted]' },
      source: null,
    });
    expect(redacted.body.body).toBe('[redacted]');
    expect(redacted.body.bytes_saved).toBe(metadata.bytes_saved);
    expect(() =>
      decodeIndependentDetail({
        item: metadata,
        body: { ...metadata, encoding: 'utf-8', body: '<script>untrusted</script>' },
        source: { effective_ip: '', ip_quality: 'unknown' },
      }),
    ).toThrow();
  });
  it('strips source extensions while preserving typed provenance and quality flags', () => {
    const metadata = entry();
    const detail = {
      item: metadata,
      body: { ...metadata, encoding: 'utf-8', body: '<script>untrusted</script>' },
      source: {
        effective_ip: '192.0.2.17',
        ip_quality: 'direct_peer',
        authorization: 'forbidden',
        quality: {
          user_agent: { truncated: true, future_flag: true },
          future_field: { invalid: true },
        },
      },
    };
    expect(decodeIndependentDetail(detail).source).toEqual({
      effective_ip: '192.0.2.17',
      ip_quality: 'direct_peer',
      quality: { user_agent: { truncated: true } },
    });
    expect(() =>
      decodeIndependentDetail({
        ...detail,
        source: { ...detail.source, quality: { user_agent: { truncated: 'true' } } },
      }),
    ).toThrow();
  });
});

it('keeps prior diagnostic metadata visible while a replacement query is pending', async () => {
  let finish!: (value: unknown) => void;
  request.apiFetch.mockResolvedValueOnce(page()).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<IndependentDiagnostics role="admin" accountId="a" scopeReady />);
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await screen.findByText(diagnosticTitle(/img_AAAAA.*Attempt 3/));
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  expect(screen.getByText(diagnosticTitle(/img_AAAAA.*Attempt 3/))).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Updating results');
  expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
  finish(page([entry('2')]));
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
});
