import { describe, expect, it } from 'vitest';
import {
  donationReturnPath,
  endpointReturnState,
  listReturnPath,
  modelListReturnPath,
} from './listReturn';

describe('list return locations', () => {
  it('keeps the donor key filters distinct from the original list return', () => {
    const detail =
      '/charity/donations/21?donation_keys_view=all&donation_keys_page=2&donation_keys_page_size=10';
    const list = '/charity?tab=donations&donation_q=school&donations_page=4';
    const state = { returnTo: list, donationReturnTo: detail };
    expect(donationReturnPath(state)).toBe(detail);
    expect(listReturnPath(endpointReturnState(state, detail), '/charity')).toBe(list);
    expect(donationReturnPath({ ...state, donationReturnTo: '/charity' })).toBe(list);
    expect(donationReturnPath({ donationReturnTo: '/charity/donations/21?x=\n' })).toBe(
      '/charity/donations/21',
    );
    expect(donationReturnPath({ donationReturnTo: '/charity/donations/21/more' })).toBeUndefined();
  });
  it('preserves the exact list filter and nested pagination context', () => {
    const returnTo = '/endpoints?page=3&page_size=50&key_page=2&q=long%20name';
    expect(listReturnPath({ returnTo }, '/endpoints')).toBe(returnTo);
  });
  it('allows model returns only by exact route and validates the original model parent', () => {
    const state = {
      returnTo: '/models?model_id=101&q=alpha',
      modelSourceEntry: 'history-key',
      modelSourceParent: '/issues?page=3',
    };
    const destination = listReturnPath(state, '/endpoints', '/issues', '/models');
    expect(destination).toBe(state.returnTo);
    expect(endpointReturnState(state, destination)).toEqual({
      returnTo: '/issues?page=3',
      modelSourceEntry: 'history-key',
    });
    expect(
      endpointReturnState({ ...state, modelSourceParent: '//other.example' }, destination),
    ).toMatchObject({ returnTo: '/models' });
    for (const returnTo of [
      '/models/101',
      '/models.example?q=1',
      '//other.example/models',
      '/models\n?x=1',
    ])
      expect(listReturnPath({ returnTo }, '/endpoints', '/issues', '/models')).toBe('/endpoints');
  });
  it.each([
    null,
    [],
    { returnTo: '//outside.example/endpoints' },
    { returnTo: '/endpoints/123' },
    { returnTo: '/endpoints\n?x=1' },
    { returnTo: 'https://outside.example/endpoints' },
    { returnTo: '/other?page=3' },
  ])('falls back for a foreign or malformed route: %j', (state) => {
    expect(listReturnPath(state, '/endpoints')).toBe('/endpoints');
  });
});

it('retains the current endpoint when inspecting a linked model', () => {
  for (const path of ['/endpoints', '/endpoints/11']) {
    const returnTo = path + '?keys_page=2&routes_endpoint_page=3';
    expect(modelListReturnPath({ returnTo })).toBe(returnTo);
    expect(
      endpointReturnState({ modelSourceParent: returnTo }, '/models?model_id=2'),
    ).toMatchObject({ returnTo });
  }
  expect(modelListReturnPath({ returnTo: '/endpoints/11/settings' })).toBe('/models');
});
