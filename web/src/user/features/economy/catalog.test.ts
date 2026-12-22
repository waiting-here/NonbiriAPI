import { afterEach, describe, expect, it, vi } from 'vitest';
import { installJsonFetchFixtures } from '../../../../test/unit/support';
import {
  type CatalogModelTypeFilter,
  DEFAULT_CHARITY_CATALOG_FILTERS,
  getCharityCatalog,
  normalizeCharityCatalog,
  readCharityCatalogUrlState,
  writeCharityCatalogFilters,
} from './catalog';

afterEach(() => {
  vi.unstubAllGlobals();
});

const SERVER_NOW = 1_800_000_000;

function catalogModel(overrides: Record<string, unknown> = {}) {
  return {
    recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
    effective_discount: { source: 'fixed', percent: 80, next_change_at: null },

    model_types: ['chat_completions', 'embeddings'],
    id: '1',
    provider: 'provider',
    model: 'model',
    full_name: '[公益]provider/model',
    pricing: {
      current_user_price_milli: '2400',
      current_user_prices_milli: null,

      mode: 'per_request',
      user_price_milli: '3000',
      discounted_user_price_milli: '2400',
      user_prices_milli: null,
      discounted_user_prices_milli: null,
    },
    discount: {
      enabled: true,
      percent: 80,
      start_at: SERVER_NOW - 10,
      end_at: SERVER_NOW + 100,
    },
    public_description: '<b>plain</b>\nsecond line',
    enabled: true,
    allowed_levels: [1, 3, 5],
    level_allowed: true,
    currently_available: true,
    availability: 'available',
    available_types:
      overrides.currently_available === false
        ? []
        : (overrides.model_types ?? ['chat_completions', 'embeddings']),
    available_for_me: (overrides.availability ?? 'available') === 'available',
    usable_types:
      (overrides.availability ?? 'available') === 'available'
        ? (overrides.model_types ?? ['chat_completions', 'embeddings'])
        : [],
    ...overrides,
  };
}

function catalogPage(
  models: unknown[] = [catalogModel()],
  pagination: Record<string, unknown> = {
    page: '1',
    page_size: 20,
    total_items: '1',
    total_pages: '1',
  },
) {
  return {
    models,
    pagination,
    donation_intake: 'open',
    server_now: SERVER_NOW,
  };
}

describe('charity catalog normalizer', () => {
  it('exposes the enabled setting and validates it independently of availability', () => {
    const read = (value: unknown) =>
      normalizeCharityCatalog(
        catalogPage([catalogModel({ auto_ignore_unsupported_parameters: value })]),
      ).models[0].autoIgnore;
    expect(read(true)).toBe(true);
    expect(read(false)).toBe(false);
    expect(() => read(null)).toThrow();
    expect(() => read(1)).toThrow();
  });
  it('accepts the complete public projection and keeps plain text and exact prices', () => {
    const result = normalizeCharityCatalog(catalogPage());
    expect(result).toMatchObject({
      donationIntake: 'open',
      serverNow: SERVER_NOW,
      pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
    });
    expect(result.models[0]).toMatchObject({
      modelTypes: ['chat_completions', 'embeddings'],
      id: '1',
      fullName: '[公益]provider/model',
      publicDescription: '<b>plain</b>\nsecond line',
      enabled: true,
      allowedLevels: [1, 3, 5],
      levelAllowed: true,
      currentlyAvailable: true,
      availability: 'available',
      pricing: {
        currentUserPriceMilli: '2400',
        userPriceMilli: '3000',
        discountedUserPriceMilli: '2400',
      },
    });
  });

  it('accepts an empty page while retaining the canonical one-page metadata', () => {
    expect(
      normalizeCharityCatalog(
        catalogPage([], { page: '1', page_size: 50, total_items: '0', total_pages: '1' }),
      ),
    ).toMatchObject({ models: [], pagination: { page: '1', page_size: 50 } });
  });

  it('rejects duplicate IDs or full names on a complete server page', () => {
    const meta = { page: '1', page_size: 20, total_items: '2', total_pages: '1' };
    const first = catalogModel();
    const second = catalogModel({ id: '2', model: 'other', full_name: '[公益]provider/other' });
    expect(normalizeCharityCatalog(catalogPage([first, second], meta)).models).toHaveLength(2);
    for (const changed of [
      { ...second, id: first.id },
      { ...first, id: second.id },
    ]) {
      expect(() => normalizeCharityCatalog(catalogPage([first, changed], meta))).toThrow();
    }
  });
  it('keeps intake separate from an empty result and validates the clock and availability', () => {
    const empty = catalogPage([], { page: '1', page_size: 20, total_items: '0', total_pages: '1' });
    for (const intake of ['open', 'closed']) {
      expect(normalizeCharityCatalog({ ...empty, donation_intake: intake })).toMatchObject({
        donationIntake: intake,
        models: [],
      });
    }
    for (const invalid of [{ donation_intake: 'unknown' }, { server_now: undefined }]) {
      expect(() => normalizeCharityCatalog({ ...empty, ...invalid })).toThrow();
    }
    for (const availability of ['no_usable_key', 'feature_disabled']) {
      expect(
        normalizeCharityCatalog(
          catalogPage([catalogModel({ availability, currently_available: false })]),
        ).models[0].availability,
      ).toBe(availability);
    }
  });
  it('strips unused model fields and rejects malformed availability', () => {
    expect(normalizeCharityCatalog(catalogPage([catalogModel({ source: 'private' })]))).toEqual(
      normalizeCharityCatalog(catalogPage([catalogModel()])),
    );
    expect(() =>
      normalizeCharityCatalog(catalogPage([catalogModel({ allowed_levels: [3, 1] })])),
    ).toThrow();
    expect(() =>
      normalizeCharityCatalog(catalogPage([catalogModel({ allowed_levels: [1, 1] })])),
    ).toThrow();
    expect(() =>
      normalizeCharityCatalog(catalogPage([catalogModel({ availability: 'unknown' })])),
    ).toThrow();
    expect(() =>
      normalizeCharityCatalog(
        catalogPage([catalogModel({ availability: 'available', enabled: false })]),
      ),
    ).toThrow();
    expect(() =>
      normalizeCharityCatalog(
        catalogPage([catalogModel({ availability: 'level_denied', level_allowed: true })]),
      ),
    ).toThrow();
    expect(() =>
      normalizeCharityCatalog(
        catalogPage([
          catalogModel({
            availability: 'available',
            currently_available: false,
            available_types: ['embeddings'],
          }),
        ]),
      ),
    ).toThrow();
    expect(() =>
      normalizeCharityCatalog(
        catalogPage([
          catalogModel({
            availability: 'no_usable_key',
            currently_available: true,
            available_for_me: true,
          }),
        ]),
      ),
    ).toThrow();
  });

  it('keeps catalog prices when an optional success summary is unreadable', () => {
    const source = catalogModel({ recent_success: { rate: 'broken' } });
    const result = normalizeCharityCatalog(catalogPage([source])).models[0];
    expect(result.recentSuccess).toBeNull();
    expect(result.fullName).toBe(source.full_name);
    expect(result.pricing).toEqual(normalizeCharityCatalog(catalogPage()).models[0].pricing);
  });

  it('checks site supply and the caller subset against the selected operation', () => {
    const own = catalogModel({
      usable_types: ['embeddings'],
      available_for_me: false,
      availability: 'no_usable_key',
    });
    const page = catalogPage([own]);
    expect(normalizeCharityCatalog(page, 'chat_completions').models[0]).toMatchObject({
      availableForMe: false,
      currentlyAvailable: true,
      usableTypes: ['embeddings'],
    });
    expect(() => normalizeCharityCatalog(page, 'embeddings')).toThrow();
    for (const bad of [['rerank'], ['embeddings', 'embeddings'], ['chat_completions'], [null]]) {
      expect(() =>
        normalizeCharityCatalog(catalogPage([{ ...own, usable_types: bad }]), 'chat_completions'),
      ).toThrow();
    }
  });
  it('keeps resource availability independent from the reader level', () => {
    expect(
      normalizeCharityCatalog(
        catalogPage([
          catalogModel({
            level_allowed: false,
            availability: 'level_denied',
            currently_available: true,
          }),
        ]),
      ).models[0],
    ).toMatchObject({ levelAllowed: false, currentlyAvailable: true });
    expect(
      normalizeCharityCatalog(
        catalogPage([
          catalogModel({
            level_allowed: false,
            availability: 'level_denied',
            currently_available: false,
          }),
        ]),
      ).models[0],
    ).toMatchObject({ levelAllowed: false, currentlyAvailable: false });
  });

  it('enforces the public-description text boundary while allowing LF and TAB', () => {
    expect(
      normalizeCharityCatalog(
        catalogPage([catalogModel({ public_description: 'line 1\nline 2\t' })]),
      ).models[0].publicDescription,
    ).toBe('line 1\nline 2\t');
    expect(() =>
      normalizeCharityCatalog(catalogPage([catalogModel({ public_description: 'bad\r' })])),
    ).toThrow();
    expect(() =>
      normalizeCharityCatalog(catalogPage([catalogModel({ public_description: '\u0080' })])),
    ).toThrow();
    expect(
      normalizeCharityCatalog(
        catalogPage([catalogModel({ public_description: 'x'.repeat(1_025) })]),
      ).models[0].publicDescription,
    ).toBe('x'.repeat(1_025));
    expect(
      normalizeCharityCatalog(
        catalogPage([catalogModel({ public_description: '界'.repeat(1_367) })]),
      ).models[0].publicDescription,
    ).toBe('界'.repeat(1_367));
  });

  it('rejects a page whose item count does not match the server window', () => {
    expect(() =>
      normalizeCharityCatalog(
        catalogPage([catalogModel()], {
          page: '2',
          page_size: 20,
          total_items: '20',
          total_pages: '1',
        }),
      ),
    ).toThrow();
    expect(() =>
      normalizeCharityCatalog(
        catalogPage([catalogModel()], {
          page: '2',
          page_size: 20,
          total_items: '22',
          total_pages: '2',
        }),
      ),
    ).toThrow();
  });
});

describe('charity catalog request', () => {
  it('sends independent access filters in the catalog query', async () => {
    const fetchMock = installJsonFetchFixtures([
      {
        method: 'GET',
        path: '/api/charity/models?view=catalog&page=2&page_size=50&q=public&allowed_for_me=false&allowed_level=3&currently_available=true&model_type=embeddings',
        body: catalogPage(
          [catalogModel({ id: '2', model: 'other', full_name: '[公益]provider/other' })],
          {
            page: '2',
            page_size: 50,
            total_items: '51',
            total_pages: '2',
          },
        ),
      },
    ]);
    const result = await getCharityCatalog({
      page: '2',
      pageSize: 50,
      query: 'public',
      allowedForMe: 'false',
      allowedLevel: '3',
      availableForMe: 'all',
      currentlyAvailable: 'true',
      modelType: 'embeddings',
    });
    expect(result.pagination.page).toBe('2');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/charity/models?view=catalog&page=2&page_size=50&q=public&allowed_for_me=false&allowed_level=3&currently_available=true&model_type=embeddings',
      expect.objectContaining({ signal: undefined }),
    );
  });

  it('omits all unlimited filters while retaining the page query', async () => {
    const fetchMock = installJsonFetchFixtures([
      {
        method: 'GET',
        path: '/api/charity/models?view=catalog&page=1&page_size=20',
        body: catalogPage(),
      },
    ]);
    await getCharityCatalog({
      page: '1',
      pageSize: 20,
      query: '',
      allowedForMe: 'all',
      allowedLevel: 'all',
      availableForMe: 'all',
      currentlyAvailable: 'all',
      modelType: 'all',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/charity/models?view=catalog&page=1&page_size=20',
      expect.objectContaining({ signal: undefined }),
    );
  });

  it('rejects invalid search bounds before making a request', async () => {
    const fetchMock = installJsonFetchFixtures([]);
    await expect(
      getCharityCatalog({
        page: '1',
        pageSize: 20,
        query: '界'.repeat(129),
        allowedForMe: 'all',
        allowedLevel: 'all',
        availableForMe: 'all',
        currentlyAvailable: 'all',
        modelType: 'all',
      }),
    ).rejects.toMatchObject({ code: 'invalid_request', status: 400 });
    await expect(
      getCharityCatalog({
        page: '1',
        pageSize: 20,
        query: 'bad\u0000query',
        allowedForMe: 'all',
        allowedLevel: 'all',
        availableForMe: 'all',
        currentlyAvailable: 'all',
        modelType: 'all',
      }),
    ).rejects.toMatchObject({ code: 'invalid_request', status: 400 });
    await expect(
      getCharityCatalog({
        page: '1',
        pageSize: 20,
        query: '',
        allowedForMe: 'all',
        allowedLevel: 'all',
        availableForMe: 'all',
        currentlyAvailable: 'all',
        modelType: 'unknown' as CatalogModelTypeFilter,
      }),
    ).rejects.toMatchObject({ code: 'invalid_request', status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('charity catalog URL filters', () => {
  it('uses the new defaults while keeping explicit unlimited selections', () => {
    expect(readCharityCatalogUrlState(new URLSearchParams()).filters).toEqual(
      DEFAULT_CHARITY_CATALOG_FILTERS,
    );
    const explicit = writeCharityCatalogFilters(
      new URLSearchParams('tab=models'),
      DEFAULT_CHARITY_CATALOG_FILTERS,
    );
    expect(explicit.toString()).toBe(
      'tab=models&allowed_for_me=true&allowed_level=all&currently_available=true&model_type=all',
    );
    expect(readCharityCatalogUrlState(explicit)).toMatchObject({
      filters: DEFAULT_CHARITY_CATALOG_FILTERS,
      issues: {},
    });
  });

  it('reports conflicting values and changes only the edited choice', () => {
    const raw = new URLSearchParams(
      'tab=models&page=3&allowed_for_me=false&allowed_for_me=true&allowed_level=03&currently_available=TRUE&q=&model_type=bad&model_type=embeddings',
    );
    expect(readCharityCatalogUrlState(raw).issues).toEqual({
      allowedForMe: 'repeated',
      allowedLevel: 'invalid',
      currentlyAvailable: 'invalid',
      modelType: 'repeated',
    });
    const next = writeCharityCatalogFilters(raw, { allowedLevel: '3' });
    expect(next.getAll('allowed_level')).toEqual(['3']);
    expect(next.getAll('allowed_for_me')).toEqual(['false', 'true']);
    expect(next.getAll('model_type')).toEqual(['bad', 'embeddings']);
    expect(next.get('currently_available')).toBe('TRUE');
    expect(next.get('page')).toBe('3');
    expect(next.get('tab')).toBe('models');
  });

  it('writes one filter at a time without dropping the search or other selections', () => {
    const next = writeCharityCatalogFilters(new URLSearchParams('tab=models&q=needle&page=4'), {
      query: 'needle',
      allowedForMe: 'false',
      allowedLevel: '3',
      currentlyAvailable: 'all',
      modelType: 'embeddings',
    });
    expect([...next.entries()].sort()).toEqual(
      Object.entries({
        tab: 'models',
        page: '4',
        q: 'needle',
        allowed_for_me: 'false',
        allowed_level: '3',
        currently_available: 'all',
        model_type: 'embeddings',
      }).sort(),
    );
  });
});
