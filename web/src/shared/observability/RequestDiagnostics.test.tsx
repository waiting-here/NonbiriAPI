import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttemptErrors, RawErrorViewer, RequestSource } from './RequestDiagnostics';
import { errorBytes, type ErrorBody } from './api';

const requests = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@shared/query/http', () => ({ apiFetch: requests.apiFetch }));
vi.mock('react-i18next', async () => {
  const { default: copy } = await import('@shared/i18n/common/en.json');
  return {
    useTranslation: () => ({
      t: (key: string) =>
        key
          .split('.')
          .reduce<unknown>((value, part) => (value as Record<string, unknown>)?.[part], copy) ??
        key,
    }),
  };
});
afterEach(() => {
  requests.apiFetch.mockReset();
});

describe('request diagnostics', () => {
  it('keeps the source warning when an invalid or truncated field has no stored value', async () => {
    requests.apiFetch.mockResolvedValueOnce({
      effective_ip: '192.0.2.17',
      ip_quality: 'trusted_forwarded',
      http_referer: 'https://client.example.test',
      origin: 'https://origin.example.test',
      quality: {
        referer: { invalid: true },
        origin: { multiple: true, truncated: false },
        user_agent: { truncated: true },
        sdk_lang: { invalid: false },
      },
    });
    const requestID = 'req_AAAAAAAAAAAAAAAAAAAAAA';
    render(<RequestSource role="steward" requestID={requestID} />);
    expect(await screen.findByText('Address supplied by a trusted proxy')).toBeVisible();
    const valueFor = (field: string) => screen.getByText(field).nextElementSibling;
    expect(valueFor('Referer')).toHaveTextContent('Invalid format');
    expect(valueFor('HTTP-Referer')).toHaveTextContent(/^https:\/\/client\.example\.test$/);
    expect(valueFor('User-Agent')).toHaveTextContent('Truncated');
    expect(valueFor('Origin')).toHaveTextContent('Multiple values received');
    expect(valueFor('Origin')).not.toHaveTextContent('Truncated');
    expect(screen.queryByText('X-Stainless-Lang')).toBeNull();
    expect(requests.apiFetch).toHaveBeenCalledTimes(1);
    expect(requests.apiFetch.mock.calls[0][0]).toBe('/api/steward/logs/' + requestID + '/source');
  });

  it('keeps the exact source text with no active links or added break characters', async () => {
    const fields = {
      origin: 'https://a.b.c.example.test:8443',
      referer: 'https://[2001:db8::1]:443',
      http_referer: 'https://' + 'a.'.repeat(40) + 'test',
    };
    requests.apiFetch.mockResolvedValueOnce(fields);
    const view = render(<RequestSource role="steward" requestID="req_AAAAAAAAAAAAAAAAAAAAAA" />);
    await screen.findByText('Origin');
    expect(Array.from(view.container.querySelectorAll('dd'), (el) => el.textContent)).toEqual(
      Object.values(fields),
    );
    expect(view.container.querySelector('a')).toBeNull();
  });

  it('fetches metadata and original bodies only after explicit requests', async () => {
    const metadata = {
      event_seq: 1,
      http_status: 503,
      content_type: 'application/json',
      bytes_saved: 18,
      truncated: false,
      save_state: 'saved',
      created_at: 1,
      expires_at: 2,
    };
    requests.apiFetch
      .mockResolvedValueOnce({ data: [metadata], next_after: null })
      .mockResolvedValueOnce({ ...metadata, encoding: 'utf-8', body: '<script>x</script>' });
    render(<AttemptErrors role="admin" requestID="req_AAAAAAAAAAAAAAAAAAAAAA" attempt={1} />);
    expect(requests.apiFetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Upstream error details' }));
    await waitFor(() => expect(requests.apiFetch).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByText('Error event 1 · HTTP 503 · 18 B'));
    expect(requests.apiFetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Load error body' }));
    await waitFor(() => expect(requests.apiFetch).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('<script>x</script>')).toBeInTheDocument();
    expect(document.querySelector('script')).toBeNull();
  });
  it('opens the selected failed attempt metadata without reading its captured body', async () => {
    requests.apiFetch.mockResolvedValueOnce({
      data: [
        {
          event_seq: 1,
          http_status: 503,
          content_type: 'text/plain',
          bytes_saved: 7,
          truncated: false,
          save_state: 'saved',
          created_at: 1,
          expires_at: 2,
        },
      ],
      next_after: null,
    });
    render(
      <AttemptErrors
        role="admin"
        requestID="req_AAAAAAAAAAAAAAAAAAAAAA"
        attempt={2}
        readMetadata
      />,
    );
    expect(await screen.findByRole('button', { name: 'Load error body' })).toBeVisible();
    expect(requests.apiFetch).toHaveBeenCalledTimes(1);
  });
  it('renders the complete saved body beyond the old preview limit as text', () => {
    const text =
      'Failed at 192.0.2.7 person@example.invalid <script>x</script> ' +
      'x'.repeat(70_000) +
      ' saved-tail';
    const body = {
      event_seq: 1,
      encoding: 'utf-8',
      body: text,
      bytes_saved: new TextEncoder().encode(text).length,
      truncated: false,
    } as ErrorBody;
    const { container } = render(<RawErrorViewer body={body} />);
    fireEvent.click(screen.getByText('Body preview'));
    expect(container.querySelector('pre')?.textContent).toBe(text);
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByRole('button', { name: 'Download error body' })).toBeEnabled();
    expect(screen.queryByText(/replaced with \[redacted\]/)).toBeNull();
  });
  it('decodes the complete original binary bytes without text conversion', () => {
    const bytes = new Uint8Array([0xff, 0, ...new TextEncoder().encode('192.0.2.7 <script>')]);
    const body = { encoding: 'base64', body: btoa(String.fromCharCode(...bytes)) } as ErrorBody;
    expect(errorBytes(body)).toEqual(bytes);
  });
  it('keeps malformed body decoding failures inside the viewer', () => {
    render(<RawErrorViewer body={{ body: 'not base64!', encoding: 'base64' } as ErrorBody} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load the error body.');
    expect(screen.queryByRole('button', { name: 'Download error body' })).toBeNull();
  });
  it('keeps other 429 responses and incomplete diagnostics generic', () => {
    const fields = {
      type: 'https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1015/',
      status: 429,
      error_code: 1015,
      error_name: 'rate_limited',
      retryable: true,
      retry_after: 30,
    };
    const body = {
      event_seq: 1,
      content_type: 'application/json',
      http_status: 429,
      encoding: 'utf-8',
      save_state: 'saved',
      truncated: false,
      body: JSON.stringify(fields),
    } as ErrorBody;
    const { rerender } = render(<RawErrorViewer body={body} />);
    expect(screen.getByText(/Cloudflare rate limiting/)).toBeVisible();
    const other = (overrides: Record<string, unknown>) => ({
      body: JSON.stringify({ ...fields, ...overrides }),
    });
    const skipped: Partial<ErrorBody>[] = [
      { http_status: 401 },
      { truncated: true },
      { save_state: 'unavailable' },
      { failure_reason: 'read_failure' },
      { encoding: 'base64', body: btoa(body.body) },
      { content_type: 'application/vnd.nonbiriapi.image-diagnostic+json' },
      { body: 'not json' },
      { body: 'null' },
      { body: JSON.stringify([fields]) },
      { body: '{"error":"quota exceeded"}' },
      other({ type: 'https://developers.cloudflare.com.example.invalid/error-1015/' }),
      other({ type: null }),
      other({ status: 503 }),
      other({ error_code: '1015' }),
      other({ error_name: 'access_denied' }),
      other({ detail: 'x'.repeat(16 * 1024) }),
    ];
    for (const value of skipped) {
      rerender(<RawErrorViewer body={{ ...body, ...value }} />);
      expect(screen.queryByText(/Cloudflare rate limiting/)).toBeNull();
    }
    for (const value of [
      { retry_after: -1 },
      { retry_after: 0 },
      { retry_after: 0.5 },
      { retry_after: '30' },
      { retry_after: Number.MAX_SAFE_INTEGER + 1 },
      { retry_after: null },
      { retryable: false },
    ]) {
      rerender(<RawErrorViewer body={{ ...body, ...other(value) }} />);
      expect(screen.getByText(/Avoid repeated retries/)).toBeVisible();
    }
    expect(requests.apiFetch).not.toHaveBeenCalled();
  });

  it('does not label non UTF-8 or truncated bytes as formattable JSON', () => {
    const body = {
      event_seq: 2,
      encoding: 'base64',
      body: '/wD+',
      bytes_saved: 3,
      truncated: true,
    } as ErrorBody;
    render(<RawErrorViewer body={body} />);
    expect(screen.getByRole('button', { name: 'Format JSON' })).toBeDisabled();
    expect(screen.getByText(/Non-UTF-8 bytes/)).toBeInTheDocument();
    expect(screen.getByText(/truncated at 1 MiB/)).toBeInTheDocument();
  });
});

it('formats a closed long preview and reuses its complete text when opened', () => {
  const raw = JSON.stringify({ message: 'x'.repeat(17_000) + 'tail' });
  const postMessage = vi.fn();
  const terminate = vi.fn();
  vi.stubGlobal(
    'Worker',
    class {
      postMessage = postMessage;
      terminate = terminate;
    },
  );
  const decode = vi.spyOn(TextDecoder.prototype, 'decode');
  const decodedBodies = () =>
    decode.mock.calls.filter(([input]) => input?.byteLength === raw.length);
  const { container, unmount } = render(
    <RawErrorViewer
      body={
        { body: raw, bytes_saved: raw.length, encoding: 'utf-8', truncated: false } as ErrorBody
      }
    />,
  );
  expect(decodedBodies()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Format JSON' }));
  expect(postMessage).toHaveBeenCalledWith({ raw, truncated: false });
  expect(decodedBodies()).toHaveLength(1);
  expect(container.querySelector('pre')).toBeNull();
  fireEvent.click(screen.getByText('Body preview'));
  expect(container.querySelector('pre')?.textContent).toBe(raw);
  expect(decodedBodies()).toHaveLength(1);
  unmount();
  expect(terminate).toHaveBeenCalled();
});

it('downloads the exact saved bytes without decoding a closed binary preview', async () => {
  const bytes = Uint8Array.from({ length: 17_000 }, (_, i) => i % 256);
  let file: Blob | undefined;
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL(value: Blob) {
        file = value;
        return 'blob:diagnostic';
      }
      static override revokeObjectURL = revoke;
    },
  );
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const decode = vi.spyOn(TextDecoder.prototype, 'decode');
  render(
    <RawErrorViewer
      body={
        {
          body: btoa(String.fromCharCode(...bytes)),
          bytes_saved: bytes.length,
          encoding: 'base64',
          truncated: false,
          event_seq: 3,
        } as ErrorBody
      }
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Download error body' }));
  expect(click).toHaveBeenCalledTimes(1);
  expect(file).toBeDefined();
  const reader = new FileReader();
  const result = new Promise<ArrayBuffer>((resolve, reject) => {
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
  });
  reader.readAsArrayBuffer(file!);
  expect(new Uint8Array(await result)).toEqual(bytes);
  expect(decode.mock.calls.some(([input]) => input?.byteLength === bytes.length)).toBe(false);
  await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:diagnostic'));
});
