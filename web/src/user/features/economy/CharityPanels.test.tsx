import { ApiError } from '@shared/query/http';
import { screen, waitFor, within } from '@testing-library/react';
import { type ReactElement, type ReactNode } from 'react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installNativeDialog } from '../../../../test/unit/nativeDialog';
import { installJsonFetchFixtures, renderWithProviders } from '../../../../test/unit/support';
import userEn from '../../i18n/en.json';
import { CharityPage } from '../../pages/CharityPage';
import * as catalogModule from './catalog';
import {
  CharityCapabilityPanel,
  DonationCard,
  DonationComposer,
  DonationIntakePanel,
  DonationKeyOverview,
  DonationKeyPanel,
} from './CharityPanels';
import * as economyQueries from './queries';
import * as coreQueries from '../core/queries';
import type { CharityCapability, Donation, DonationKey, EndpointKeyChoice } from './types';

installNativeDialog();

afterEach(() => {
  vi.unstubAllGlobals();
});

const pageMocks = vi.hoisted(() => ({
  usePublicConfig: vi.fn(),
  useUserSession: vi.fn(),
}));

const pickerHarness = vi.hoisted(() => ({
  choices: [] as unknown[],
  readBlocked: false,
  preselect: vi.fn(),
}));

vi.mock('@shared/query/publicConfig', async (loadOriginal) => ({
  ...(await loadOriginal<typeof import('@shared/query/publicConfig')>()),
  usePublicConfig: pageMocks.usePublicConfig,
}));

vi.mock('../../data', async (loadOriginal) => ({
  ...(await loadOriginal<typeof import('../../data')>()),
  useUserSession: pageMocks.useUserSession,
}));

vi.mock('./queries', async (loadOriginal) => ({
  ...(await loadOriginal<typeof import('./queries')>()),
  useDonationIntake: vi.fn(),
  useDonation: vi.fn(),
  useCreateDonation: vi.fn(),
  useEditDonation: vi.fn(),
  useWithdrawDonation: vi.fn(),
  useTerminateDonation: vi.fn(),
}));

vi.mock('../core/queries', async (loadOriginal) => ({
  ...(await loadOriginal<typeof import('../core/queries')>()),
  useEndpointCreateOptions: vi.fn(),
}));

vi.mock('./catalog', async (loadOriginal) => ({
  ...(await loadOriginal<typeof import('./catalog')>()),
  useCharityCatalog: vi.fn(),
}));

type PickerHarnessProps = {
  accountId: string;
  selected: readonly EndpointKeyChoice[];
  onChange: (choices: EndpointKeyChoice[]) => void;
  disabled?: boolean;
  enabled?: boolean;
  renderSelected?: (choice: EndpointKeyChoice) => ReactNode;
  onReadStateChange?: (blocked: boolean) => void;
};

vi.mock('./DonationResourcePicker', async () => {
  const React = await import('react');
  function TestDonationResourcePicker({
    selected,
    onChange,
    disabled = false,
    enabled = true,
    renderSelected,
    onReadStateChange,
  }: PickerHarnessProps) {
    const available = pickerHarness.choices as readonly EndpointKeyChoice[];
    const readBlocked = pickerHarness.readBlocked;
    React.useEffect(() => {
      onReadStateChange?.(readBlocked || !enabled);
    }, [enabled, onReadStateChange, readBlocked]);
    return (
      <section data-testid="donation-resource-picker">
        {available.map((choice) => {
          const checked = selected.some((item) => item.key.id === choice.key.id);
          const rowDisabled = disabled || !enabled || choice.eligibility !== 'eligible';
          return (
            <label key={choice.key.id}>
              <input
                type="checkbox"
                aria-label={`Select resource key ${choice.key.id}`}
                checked={checked}
                disabled={rowDisabled}
                onChange={(event) => {
                  if (event.currentTarget.checked) {
                    onChange([...selected, choice]);
                  } else {
                    onChange(selected.filter((item) => item.key.id !== choice.key.id));
                  }
                }}
              />
              <span>{`Resource ${choice.key.id}`}</span>
            </label>
          );
        })}
        <div data-testid="donation-resource-picker-selected">
          {selected.map((choice) => (
            <div key={choice.key.id}>{renderSelected?.(choice)}</div>
          ))}
        </div>
      </section>
    );
  }
  return {
    DonationResourcePicker: TestDonationResourcePicker,
    resolvePreselectedDonationChoice: pickerHarness.preselect,
  };
});

const protocolServices = [
  'chat_completions',
  'responses',
  'responses_compact',
  'responses_input_tokens',
  'embeddings',
  'images_generations',
  'images_edits',
  'images_variations',
  'audio_speech',
  'audio_transcriptions',
  'audio_translations',
  'completions',
  'moderations',
  'decisions',
  'rerank',
] as const;

const choices: EndpointKeyChoice[] = [
  {
    endpoint: {
      id: '11',
      connectorType: 'openai-compatible',
      baseUrl: 'https://api.example.test/v1',
      origin: { kind: 'custom' },
      note: '',
      enabled: false,
      revision: '1',
      keyCount: '1',
      createdAt: 1_788_100_000,
      updatedAt: 1_788_100_000,
    },
    key: {
      id: '61',
      nativeServices: ['chat_completions', 'responses'],
      credentialId: '81',
      credentialVersion: '1',
      grantRevision: '1',
      discoverySourceId: null,
      endpointId: '11',
      displayHead: 'sk-a',
      displayTail: 'tail',
      note: 'existing key',
      enabled: false,
      forceStoreFalse: true,
      maxConcurrency: 0,
      maxRPM: 0,
      suspensionState: 'none',
      revision: '2',
      createdAt: 1_788_100_000,
      updatedAt: 1_788_100_000,
    },
    eligibility: 'eligible',
  },
];

const mainstreamChoice: EndpointKeyChoice = {
  endpoint: {
    ...choices[0].endpoint,
    id: '12',
    origin: {
      kind: 'mainstream',
      channelId: 'mch_abcdefghijklmnopqrstuA',
      name: 'Main channel',
    },
  },
  key: { ...choices[0].key, id: '62', endpointId: '12' },
  eligibility: 'eligible',
};

const otherMainstreamChoice: EndpointKeyChoice = {
  ...mainstreamChoice,
  endpoint: {
    ...mainstreamChoice.endpoint,
    id: '13',
    origin: {
      kind: 'mainstream',
      channelId: 'mch_abcdefghijklmnopqrstvA',
      name: 'Other channel',
    },
  },
  key: { ...mainstreamChoice.key, id: '63', endpointId: '13' },
};

const CHARITY_OPEN: CharityCapability = {
  state: 'available',
  models: [
    {
      recurringDiscount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },
      effectiveDiscount: { source: 'fixed', percent: 80, next_change_at: null },

      modelTypes: ['chat_completions', 'embeddings'],
      id: '7',
      provider: 'provider',
      model: 'charity-model',
      fullName: '[公益]provider/charity-model',
      pricing: {
        currentUserPriceMilli: '2400',

        mode: 'per_request',
        userPriceMilli: '3000',
        discountedUserPriceMilli: '2400',
      },
      discount: {
        enabled: true,
        percent: 80,
        startAt: 1_788_099_000,
        endAt: 1_788_101_000,
      },
    },
  ],
  donationIntake: 'open',
  serverNow: 1_788_100_000,
};

const charityCopy = userEn.user.charity;

function withPickerChoices(
  element: ReactElement,
  availableChoices: readonly EndpointKeyChoice[] = choices,
): ReactElement {
  pickerHarness.choices = [...availableChoices];
  return element;
}

function createMutation(error: ApiError) {
  const mutation = {
    data: undefined,
    error: error as unknown,
    isPending: false,
    outcome: 'idle' as string,
    variables: undefined as unknown,
    checkForRetry: vi.fn(async () => true),
    refreshError: null as unknown,
    refresh: vi.fn(async () => undefined),
    reconcileGeneration: 0,
    reconcileError: null as unknown,
    isReconciling: false,
    retryReconcile: vi.fn(async () => undefined),
    reset: vi.fn(),
    mutateAsync: vi.fn(async (input: unknown) => {
      mutation.variables = structuredClone(input);
      mutation.outcome = error.status === 409 ? 'conflict' : 'unknown';
      throw error;
    }),
  };
  return mutation;
}

function successfulMutation(reconcileError: ApiError | null = null) {
  const mutation = {
    data: undefined,
    error: null,
    isPending: false,
    outcome: 'idle' as string,
    refreshError: reconcileError as unknown,
    refresh: vi.fn(async () => {
      mutation.outcome = 'confirmed';
      mutation.refreshError = null;
      mutation.reconcileGeneration += 1;
    }),
    reconcileGeneration: 0,
    reconcileError: reconcileError as unknown,
    isReconciling: false,
    retryReconcile: vi.fn(async () => {
      mutation.reconcileError = null;
      mutation.reconcileGeneration += 1;
    }),
    reset: vi.fn(),
    mutateAsync: vi.fn(async () => {
      mutation.outcome = reconcileError ? 'refresh-failed' : 'confirmed';
      if (reconcileError) {
        mutation.reconcileError = reconcileError;
      } else {
        mutation.reconcileGeneration += 1;
      }
      return { id: '71', status: 'pending', keys: [] };
    }),
  };
  return mutation;
}

describe('donation intake authority', () => {
  it.each(['open', 'closed'] as const)(
    'renders the required %s capability without inference',
    async (state) => {
      const rendered = await renderWithProviders(<DonationIntakePanel state={state} />, {
        station: 'user',
        role: 'user',
      });
      expect(screen.getByText(charityCopy.intakeState[state])).toBeInTheDocument();
      expect(screen.getByText(charityCopy.intakeBody[state])).toBeInTheDocument();
      expect(rendered.container).not.toHaveTextContent('unknown');
    },
  );
});

describe('donation description and decision', () => {
  const donation: Donation = {
    id: '41',
    status: 'pending',
    revision: '9',
    description: 'Original note',
    reviewResult: null,
    keys: [],
    createdAt: 1788100000,
    updatedAt: 1788100010,
  };
  const options = { station: 'user', role: 'user' } as const;
  const button = (name: string) => screen.getByRole('button', { name });
  const field = () => screen.getByRole('textbox', { name: /donation description/i });
  const open = async (edit = successfulMutation()) => {
    vi.mocked(economyQueries.useEditDonation).mockReturnValue(edit as never);
    const view = await renderWithProviders(<DonationCard donation={donation} />, options);
    await view.user.click(button('Edit'));
    return view;
  };
  beforeEach(() => {
    vi.mocked(economyQueries.useEditDonation).mockReturnValue(successfulMutation() as never);
    vi.mocked(economyQueries.useWithdrawDonation).mockReturnValue(successfulMutation() as never);
    vi.mocked(economyQueries.useTerminateDonation).mockReturnValue(successfulMutation() as never);
  });
  it('compares both edits after a refresh and requires another decision if the saved note changes again', async () => {
    const edit = successfulMutation();
    const view = await open(edit);
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(button('Save')).toBeDisabled();
    const shared = '两页同一项 🐋 ' + 'first paragraph '.repeat(6);
    const mine = shared + 'second copy';
    await view.user.clear(field());
    await view.user.paste(mine);
    const latest = { ...donation, revision: '10', description: shared + 'first copy' };
    view.rerender(<DonationCard donation={latest} />);
    expect(field()).toHaveValue(mine);
    expect(button('Save')).toBeDisabled();
    const comparison = () =>
      [...view.container.querySelectorAll('.nb-key-limits__versions dd')].map(
        (dd) => dd.textContent,
      );
    expect(comparison()).toEqual([
      donation.description,
      expect.stringContaining('first copy'),
      expect.stringContaining('second copy'),
    ]);
    await view.user.click(button('Show full descriptions'));
    expect(comparison()).toEqual([donation.description, latest.description, mine]);
    await view.user.click(button('Keep my edits'));
    expect(field()).toHaveFocus();
    expect(button('Save')).toBeEnabled();
    expect(edit.mutateAsync).not.toHaveBeenCalled();
    view.rerender(
      <DonationCard donation={{ ...latest, revision: '11', description: 'A later edit' }} />,
    );
    expect(button('Save')).toBeDisabled();
    await view.user.click(button('Keep my edits'));
    await view.user.click(button('Save'));
    expect(edit.mutateAsync).toHaveBeenCalledTimes(1);
    expect(edit.mutateAsync).toHaveBeenCalledWith({
      id: donation.id,
      expectedRevision: '11',
      description: mine,
    });
  });
  it('follows clean and matching reads, preserves unrelated edits, and allows adopting the saved note', async () => {
    const edit = successfulMutation();
    const view = await open(edit);
    const update = (description: string, revision: string) =>
      view.rerender(<DonationCard donation={{ ...donation, description, revision }} />);
    update('Latest', '10');
    expect(field()).toHaveValue('Latest');
    await view.user.type(field(), ' note');
    update('Latest', '11');
    expect(field()).toHaveValue('Latest note');
    expect(button('Save')).toBeEnabled();
    update('Latest note', '12');
    expect(button('Save')).toBeDisabled();
    update('Next value', '13');
    expect(field()).toHaveValue('Next value');
    await view.user.type(field(), ' changed');
    update('Saved instead', '14');
    await view.user.click(button('Use saved value'));
    expect(field()).toHaveValue('Saved instead');
    expect(field()).toHaveFocus();
    expect(button('Save')).toBeDisabled();
    expect(edit.mutateAsync).not.toHaveBeenCalled();
  });
  it('keeps a local draft available to copy when a reviewer closes the edit window', async () => {
    const edit = successfulMutation();
    const view = await open(edit);
    expect(field()).toHaveFocus();
    await view.user.type(field(), ' for next time');
    view.rerender(<DonationCard donation={{ ...donation, revision: '10', status: 'approved' }} />);
    expect(field()).toHaveAttribute('readonly');
    expect(field()).toHaveValue('Original note for next time');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.getByText(charityCopy.descriptionClosed)).toBeVisible();
    await view.user.click(button('Close'));
    expect(screen.getByText(donation.description)).toBeVisible();
    expect(button('Terminate')).toBeEnabled();
    expect(edit.mutateAsync).not.toHaveBeenCalled();
  });

  it('unlocks an interrupted save after the detail itself reloads, including a same-value read', async () => {
    const conflict = createMutation(new ApiError('conflict', 'changed', 409));
    conflict.reconcileError = new ApiError('service_unavailable', 'read unavailable', 503);
    vi.mocked(economyQueries.useEditDonation).mockReturnValue(conflict as never);
    const view = await renderWithProviders(
      <DonationCard donation={donation} readAt={1} />,
      options,
    );
    await view.user.click(button('Edit'));
    await view.user.type(field(), ' in progress');
    await view.user.click(button('Save'));
    view.rerender(<DonationCard donation={donation} readAt={1} disabled />);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(field()).toHaveValue('Original note in progress');
    view.rerender(<DonationCard donation={donation} readAt={2} />);
    expect(button('Save')).toBeEnabled();
    expect(conflict.retryReconcile).not.toHaveBeenCalled();
    expect(conflict.mutateAsync).toHaveBeenCalledTimes(1);
  });

  it('shows a confirmed edit with a failed read next to the description and only retries the read', async () => {
    const edit = successfulMutation(new ApiError('service_unavailable', 'not available', 503));
    const view = await open(edit);
    await view.user.type(field(), ' shared');
    await view.user.click(button('Save'));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(button('Edit')).toBeDisabled();
    expect(button('Withdraw')).toBeDisabled();
    await view.user.click(retry);
    expect(edit.retryReconcile).toHaveBeenCalledTimes(1);
    expect(edit.mutateAsync).toHaveBeenCalledTimes(1);
    view.rerender(
      <DonationCard
        donation={{ ...donation, revision: '10', description: 'Original note shared' }}
      />,
    );
    expect(button('Edit')).toBeEnabled();
    expect(screen.getByText('Original note shared')).toBeVisible();
    expect(screen.getByText(charityCopy.descriptionSaved)).toBeVisible();
  });
  it.each([
    ['withdraw', 'pending'],
    ['terminate', 'approved'],
  ] as const)(
    'pins the original saved donation during %s confirmation',
    async (operation, status) => {
      const mutation = successfulMutation();
      vi.mocked(
        operation === 'withdraw'
          ? economyQueries.useWithdrawDonation
          : economyQueries.useTerminateDonation,
      ).mockReturnValue(mutation as never);
      const current = { ...donation, status };
      const view = await renderWithProviders(<DonationCard donation={current} />, options);
      if (status === 'pending') {
        await view.user.click(button('Edit'));
        await view.user.type(field(), ' unsaved');
      }
      const label = charityCopy[operation];
      await view.user.click(button(label));
      const dialog = screen.getByRole('alertdialog');
      expect(dialog).toHaveTextContent('Donation #41');
      expect(dialog).toHaveTextContent('Original note');
      expect(dialog).not.toHaveTextContent('unsaved');
      expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
      view.rerender(
        <DonationCard donation={{ ...current, revision: '10', description: 'Another note' }} />,
      );
      expect(dialog).toHaveTextContent('Original note');
      const confirm = within(dialog).getByRole('button', { name: label });
      expect(confirm).toBeDisabled();
      await view.user.click(confirm);
      expect(mutation.mutateAsync).not.toHaveBeenCalled();
      await view.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      if (status === 'pending') expect(field()).toHaveValue('Original note unsaved');
      await view.user.click(button(label));
      expect(screen.getByRole('alertdialog')).toHaveTextContent('Another note');
      await view.user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: label }),
      );
      expect(mutation.mutateAsync).toHaveBeenCalledTimes(1);
      expect(mutation.mutateAsync).toHaveBeenCalledWith({ id: '41', expectedRevision: '10' });
    },
  );
});

describe('public charity pricing', () => {
  it('keeps active filters reachable when a refresh leaves only one model', async () => {
    const extra = {
      ...CHARITY_OPEN.models[0],
      id: '8',
      fullName: '[公益]provider/extra',
      model: 'extra',
    };
    const rendered = await renderWithProviders(
      <CharityCapabilityPanel
        capability={{ ...CHARITY_OPEN, models: [...CHARITY_OPEN.models, extra] }}
      />,
      { station: 'user', role: 'user' },
    );
    await rendered.user.type(screen.getByRole('searchbox'), 'extra');
    expect(screen.getAllByRole('table')).toHaveLength(2);
    await rendered.user.click(screen.getByRole('button', { name: 'Search' }));
    rendered.rerender(<CharityCapabilityPanel capability={CHARITY_OPEN} />);
    expect(screen.getByRole('searchbox')).toHaveValue('extra');
    expect(screen.queryByRole('table')).toBeNull();
    await rendered.user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByRole('table', { name: charityCopy.priceCaption })).toBeVisible();
  });

  it('shows the server-projected current offer without donor economics', async () => {
    await renderWithProviders(<CharityCapabilityPanel capability={CHARITY_OPEN} />, {
      station: 'user',
      role: 'user',
    });
    const table = screen.getByRole('table', { name: charityCopy.priceCaption });
    expect(within(table).getByLabelText(`${charityCopy.originalPrice}: 3`)).toBeVisible();
    expect(within(table).getByLabelText(`${charityCopy.currentPrice}: 2.4`)).toBeVisible();
    expect(
      screen.getByText(charityCopy.discountPercent.replace('{{percent}}', '20')),
    ).toBeVisible();
    expect(screen.queryByText(charityCopy.donorReward)).toBeNull();
  });

  it('announces a scheduled token offer while showing base prices', async () => {
    const scheduled: CharityCapability = {
      ...CHARITY_OPEN,
      models: [
        {
          ...CHARITY_OPEN.models[0],
          effectiveDiscount: {
            source: 'fixed',
            percent: 100,
            next_change_at: CHARITY_OPEN.serverNow + 600,
          },
          pricing: {
            currentUserPricesMilli: {
              uncachedInput: '1000',
              cacheWriteInput: '2000',
              cacheReadInput: '500',
              output: '3000',
            },

            mode: 'per_token',
            userPricesMilli: {
              uncachedInput: '1000',
              cacheWriteInput: '2000',
              cacheReadInput: '500',
              output: '3000',
            },
            discountedUserPricesMilli: {
              uncachedInput: '500',
              cacheWriteInput: '1000',
              cacheReadInput: '250',
              output: '1500',
            },
          },
          discount: {
            enabled: true,
            percent: 50,
            startAt: CHARITY_OPEN.serverNow + 600,
            endAt: CHARITY_OPEN.serverNow + 1200,
          },
        },
      ],
    };
    await renderWithProviders(<CharityCapabilityPanel capability={scheduled} />, {
      station: 'user',
      role: 'user',
    });
    expect(screen.getByText(charityCopy.discountUpcoming, { exact: false })).toBeVisible();
    expect(screen.getByLabelText(`${charityCopy.currentPrice}: 0.5`)).toBeVisible();
    expect(screen.queryByLabelText(`${charityCopy.currentPrice}: 0.25`)).toBeNull();
  });
});

type TestUser = Awaited<ReturnType<typeof renderWithProviders>>['user'];

function donationCheckboxes() {
  return [
    ...screen.getAllByLabelText(/Select resource key/),
    screen.getByLabelText(charityCopy.ownershipAuthorization),
  ];
}

async function clickDonationCheckbox(user: TestUser, checkbox: HTMLElement) {
  const picker = checkbox.closest<HTMLElement>('.nb-expandable-panel');
  if (picker?.hidden) {
    await user.click(screen.getByRole('button', { name: charityCopy.presentation.openPicker }));
  }
  await user.click(checkbox);
}

async function declinePublicThanks(user: TestUser) {
  await user.click(
    within(screen.getByRole('radiogroup', { name: 'Accept a public Discord thank-you' })).getByRole(
      'radio',
      { name: 'No' },
    ),
  );
}

describe('donation composer recovery', () => {
  beforeEach(() => {
    sessionStorage.clear();
    pickerHarness.choices = [...choices];
    pickerHarness.readBlocked = false;
    vi.mocked(coreQueries.useEndpointCreateOptions).mockReturnValue({
      data: {
        base_connector_types: ['openai-compatible'],
        mainstream_channels: [],
        native_service_options: [
          {
            connector_type: 'openai-compatible',
            configuration_type: 'openai-compatible',
            native_services: [...protocolServices],
            default_native_services: ['chat_completions', 'embeddings', 'images_generations'],
            rerank_formats: ['generic', 'cohere', 'jina', 'voyage', 'siliconflow'],
          },
        ],
      },
      isPending: false,
      isFetching: false,
      error: null,
    } as never);
    pageMocks.useUserSession.mockReturnValue({
      data: { user: { id: '7', username: 'owner', effective_level: 1, donation_credit: '0' } },
      error: null,
      isPending: false,
      refetch: vi.fn(),
    });
    pageMocks.usePublicConfig.mockReturnValue({
      data: { announcementEpoch: 'announcement-1' },
    });
    vi.mocked(catalogModule.useCharityCatalog).mockReturnValue({
      data: {
        models: [],
        pagination: { page: '1', page_size: 20, total_items: '0', total_pages: '1' },
        donationIntake: 'open',
        serverNow: 1_788_100_000,
      },
      error: null,
      isPending: false,
      isFetching: false,
      refetch: vi.fn(),
    } as never);
  });

  it('retains the same owner editor only over temporary detail read failures', async () => {
    const edit = successfulMutation(),
      withdraw = successfulMutation();
    vi.mocked(economyQueries.useEditDonation).mockReturnValue(edit as never);
    vi.mocked(economyQueries.useWithdrawDonation).mockReturnValue(withdraw as never);
    vi.mocked(economyQueries.useTerminateDonation).mockReturnValue(successfulMutation() as never);
    const detail = {
      data: {
        id: '41',
        status: 'pending',
        revision: '9',
        description: 'Original',
        keys: [],
        createdAt: 1_788_100_000,
        updatedAt: 1_788_100_010,
      },
      error: null as Error | null,
      isFetching: false,
      isPending: false,
      refetch: vi.fn(),
    };
    vi.mocked(economyQueries.useDonation).mockReturnValue(detail as never);
    const page = () => (
      <Routes>
        <Route path="/charity/donations/:donationId" element={<CharityPage />} />
      </Routes>
    );
    const view = await renderWithProviders(page(), {
      station: 'user',
      role: 'user',
      route: '/charity/donations/41',
    });
    await view.user.click(screen.getByRole('button', { name: 'Edit' }));
    const field = screen.getByRole('textbox', { name: /donation description/i });
    await view.user.clear(field);
    await view.user.type(field, 'My draft');
    detail.error = new ApiError('service_unavailable', 'Temporary problem', 503);
    view.rerender(page());
    expect(field).toBeInTheDocument();
    expect(field).toBeDisabled();
    expect(field).toHaveValue('My draft');
    detail.error = null;
    view.rerender(page());
    expect(field).toBeEnabled();
    expect(field).toHaveValue('My draft');
    await view.user.click(screen.getByRole('button', { name: 'Withdraw' }));
    const dialog = await screen.findByRole('alertdialog');
    detail.error = new ApiError('service_unavailable', 'Temporary problem', 503);
    view.rerender(page());
    expect(within(dialog).getByRole('button', { name: 'Withdraw' })).toBeDisabled();
    await view.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(withdraw.mutateAsync).not.toHaveBeenCalled();
    expect(field).toHaveValue('My draft');
    for (const status of [403, 404]) {
      detail.error = new ApiError(
        status === 404 ? 'not_found' : 'forbidden',
        'No longer available',
        status,
      );
      view.rerender(page());
      expect(
        screen.queryByRole('textbox', { name: /donation description/i }),
      ).not.toBeInTheDocument();
      expect(screen.queryByText('Original')).not.toBeInTheDocument();
    }
    expect(edit.mutateAsync).not.toHaveBeenCalled();
  });

  it('shows the configured donation notice and falls back to the built-in copy', async () => {
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(successfulMutation() as never);
    const rendered = await renderWithProviders(
      withPickerChoices(
        <DonationComposer
          draftNamespace="account-notice"
          notice={'Operator guidance\nCheck costs before sharing.'}
        />,
      ),
      { station: 'user', role: 'user' },
    );
    expect(screen.getByText(charityCopy.presentation.modelSetupHelp)).toBeVisible();
    expect(
      screen.getByRole('textbox', { name: charityCopy.donationDescription }),
    ).toHaveAccessibleDescription(charityCopy.presentation.descriptionHelp);
    await rendered.user.click(screen.getByText(charityCopy.disclosureTitle));
    expect(screen.getByRole('heading', { name: charityCopy.donationNoticeTitle })).toBeVisible();
    expect(screen.getByText(/Operator guidance/)).toHaveTextContent(
      'Operator guidance Check costs before sharing.',
    );

    rendered.rerender(
      withPickerChoices(<DonationComposer draftNamespace="account-notice" notice="" />),
    );
    expect(screen.getByText(charityCopy.donationNoticeDefault)).toBeVisible();
  });

  it('retains an unknown submission across announcement changes and retries the same intent', async () => {
    const mutation = createMutation(new ApiError('network_error', 'response lost', 0));
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    const Host = ({ epoch }: { epoch: string }) => (
      <section data-epoch={epoch}>
        {withPickerChoices(<DonationComposer draftNamespace="account-recovery" />)}
      </section>
    );
    const view = await renderWithProviders(<Host epoch="first" />, {
      station: 'user',
      role: 'user',
    });
    await view.user.type(
      screen.getByRole('textbox', { name: /donation description/i }),
      'keep the original intent',
    );
    const checkboxes = donationCheckboxes();
    await clickDonationCheckbox(view.user, checkboxes[0]);
    await clickDonationCheckbox(view.user, checkboxes[1]);
    await declinePublicThanks(view.user);
    await view.user.click(screen.getByRole('button', { name: /submit for review/i }));
    const original = structuredClone(mutation.mutateAsync.mock.calls[0]![0]);
    view.rerender(<Host epoch="second" />);
    expect(screen.getByRole('textbox', { name: /donation description/i })).toHaveValue(
      'keep the original intent',
    );
    expect(checkboxes[0]).toBeChecked();
    expect(checkboxes[1]).toBeChecked();
    expect(screen.getByRole('button', { name: /submit for review/i })).toBeDisabled();
    await view.user.click(
      screen.getByRole('button', { name: userEn.user.workflows.confirmDonation }),
    );
    expect(mutation.mutateAsync.mock.calls[1]![0]).toEqual(original);
  });

  it('retries a failed service lookup without discarding the selected key or draft', async () => {
    const mutation = successfulMutation();
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    const options = vi.mocked(coreQueries.useEndpointCreateOptions);
    const ready = options.getMockImplementation()!;
    const refetch = vi.fn(() => options.mockImplementation(ready));
    options.mockReturnValue({ error: new Error('unavailable'), refetch } as never);
    const composer = <DonationComposer draftNamespace="account-9" />;
    const view = await renderWithProviders(composer, { station: 'user', role: 'user' });
    const [key, authorization] = donationCheckboxes();
    await clickDonationCheckbox(view.user, key);
    await clickDonationCheckbox(view.user, authorization);
    await declinePublicThanks(view.user);
    const description = screen.getByRole('textbox', { name: /donation description/i });
    await view.user.type(description, 'Available for everyone');
    const submit = screen.getByRole('button', { name: /submit for review/i });
    expect(submit).toBeDisabled();
    expect(screen.getByText(charityCopy.serviceOptionsUnavailable)).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledOnce();
    view.rerender(<DonationComposer draftNamespace="account-9" />);
    expect(description).toHaveValue('Available for everyone');
    expect(key).toBeChecked();
    expect(authorization).toBeChecked();
    await view.user.click(submit);
    expect(mutation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        keys: [expect.objectContaining({ endpointKeyId: '61', nativeServices: protocolServices })],
      }),
    );
  });

  it('preserves selected keys, authorization and description after an explicit conflict', async () => {
    const mutation = createMutation(new ApiError('conflict', 'revision changed', 409));
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    const view = await renderWithProviders(
      withPickerChoices(<DonationComposer draftNamespace="conflict" />),
      { station: 'user', role: 'user' },
    );
    await view.user.type(
      screen.getByRole('textbox', { name: /donation description/i }),
      'keep my draft',
    );
    const checkboxes = donationCheckboxes();
    await clickDonationCheckbox(view.user, checkboxes[0]);
    await clickDonationCheckbox(view.user, checkboxes[1]);
    await declinePublicThanks(view.user);
    await view.user.click(screen.getByRole('button', { name: /submit for review/i }));
    expect(screen.getByRole('textbox', { name: /donation description/i })).toHaveValue(
      'keep my draft',
    );
    expect(checkboxes[0]).toBeChecked();
    expect(checkboxes[1]).toBeChecked();
    const remove = screen.getByRole('button', { name: /remove/i });
    expect(remove).toBeEnabled();
  });

  it('can remove and submit selected keys while unrelated picker reads fail', async () => {
    pickerHarness.readBlocked = true;
    const mutation = successfulMutation();
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    const view = await renderWithProviders(
      withPickerChoices(<DonationComposer draftNamespace="browse-failed" />),
      { station: 'user', role: 'user' },
    );
    await view.user.type(
      screen.getByRole('textbox', { name: /donation description/i }),
      'selected valid resource',
    );
    const checkboxes = donationCheckboxes();
    await clickDonationCheckbox(view.user, checkboxes[0]);
    await clickDonationCheckbox(view.user, checkboxes[1]);
    await declinePublicThanks(view.user);
    expect(screen.getByRole('button', { name: /remove/i })).toBeEnabled();
    const submit = screen.getByRole('button', { name: /submit for review/i });
    expect(submit).toBeEnabled();
    await view.user.click(submit);
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(1);
  });

  it('resumes a pending key selection when the user comes back to the donate tab', async () => {
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(successfulMutation() as never);
    vi.mocked(economyQueries.useDonationIntake).mockReturnValue({
      data: 'open',
      error: null,
      isFetching: false,
    } as never);
    pickerHarness.preselect
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(choices[0]);
    const view = await renderWithProviders(<CharityPage />, {
      station: 'user',
      role: 'user',
      route: '/charity?tab=donate&preselect_endpoint_id=11&preselect_key_id=61',
    });
    await screen.findByText(charityCopy.loadingKey);
    await view.user.click(screen.getByRole('tab', { name: 'Shared models' }));
    expect(pickerHarness.preselect.mock.calls[0]![2].aborted).toBe(true);
    await view.user.click(screen.getByRole('tab', { name: 'Donate my keys' }));
    expect(await screen.findByRole('button', { name: /Remove.*existing key/i })).toBeEnabled();
  });

  it('keeps the page composer unwritable while hidden and restores its draft on return', async () => {
    const mutation = successfulMutation();
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    vi.mocked(economyQueries.useDonationIntake).mockReturnValue({
      data: 'open',
      error: null,
      isPending: false,
      isFetching: false,
      refetch: vi.fn(),
    } as never);
    const rendered = await renderWithProviders(withPickerChoices(<CharityPage />), {
      station: 'user',
      role: 'user',
    });
    const user = rendered.user;
    await user.click(screen.getByRole('tab', { name: 'Donate my keys' }));
    const description = screen.getByRole('textbox', { name: /donation description/i });
    await user.type(description, 'draft kept while hidden');
    const keyCheckbox = screen.getByLabelText('Select resource key 61');
    await clickDonationCheckbox(user, keyCheckbox);
    await clickDonationCheckbox(user, donationCheckboxes()[1]);
    await declinePublicThanks(user);
    const submit = screen.getByRole('button', { name: /submit for review/i });
    expect(submit).toBeEnabled();

    await user.click(screen.getByRole('tab', { name: 'Shared models' }));
    expect(description).toBeDisabled();
    expect(keyCheckbox).toBeDisabled();
    expect(submit).toBeDisabled();
    await user.click(submit);
    expect(mutation.mutateAsync).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('nonbiri:charity-donation-draft:v1:7')).toBe(
      JSON.stringify({ description: 'draft kept while hidden' }),
    );

    await user.click(screen.getByRole('tab', { name: 'Donate my keys' }));
    await waitFor(() => expect(description).toBeEnabled());
    expect(description).toHaveValue('draft kept while hidden');
    expect(screen.getByRole('button', { name: /submit for review/i })).toBeEnabled();
  });

  it('asks for an explicit thanks decision even when ownership has already been authorized', async () => {
    const mutation = successfulMutation();
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    const rendered = await renderWithProviders(
      withPickerChoices(<DonationComposer draftNamespace="thanks-required" />, [choices[0]]),
      { station: 'user', role: 'user' },
    );
    await rendered.user.click(screen.getByLabelText('Select resource key 61'));
    await rendered.user.type(
      screen.getByRole('textbox', { name: /donation description/i }),
      'Shared resource',
    );
    await rendered.user.click(screen.getByLabelText(charityCopy.ownershipAuthorization));
    const radios = screen.getAllByRole('radio');
    expect(radios.every((radio) => !(radio as HTMLInputElement).checked)).toBe(true);
    await rendered.user.click(screen.getByRole('button', { name: /submit for review/i }));
    expect(mutation.mutateAsync).not.toHaveBeenCalled();
    expect(radios.some((radio) => document.activeElement === radio)).toBe(true);
  });

  it('keeps a successful submit locked when reconciliation fails and retries only the read', async () => {
    const refreshFailure = new ApiError('network_error', 'refresh failed', 0);
    const mutation = successfulMutation(refreshFailure);
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    const rendered = await renderWithProviders(
      withPickerChoices(<DonationComposer draftNamespace="account-8c" />),
      { station: 'user', role: 'user' },
    );
    const user = rendered.user;
    await user.type(
      screen.getByRole('textbox', { name: /donation description/i }),
      'Shared resource',
    );
    const keyCheckbox = screen.getByLabelText('Select resource key 61');
    await clickDonationCheckbox(user, keyCheckbox);
    await clickDonationCheckbox(user, donationCheckboxes()[1]);
    await declinePublicThanks(user);
    const submit = screen.getByRole('button', { name: /submit for review/i });
    await user.click(submit);

    await waitFor(() => expect(mutation.mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutation.reconcileGeneration).toBe(0);
    expect(submit).toBeDisabled();
    expect(keyCheckbox).toBeDisabled();
    const retry = screen.getByRole('button', { name: 'Check again' });
    expect(retry).toBeVisible();

    await user.click(retry);
    expect(mutation.refresh).toHaveBeenCalledTimes(1);
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(1);
    expect(mutation.reconcileGeneration).toBe(1);

    rendered.rerender(withPickerChoices(<DonationComposer draftNamespace="account-8c" />));
    expect(screen.getByText(charityCopy.submitted)).toBeInTheDocument();
    const refreshedKeyCheckbox = screen.getByLabelText('Select resource key 61');
    expect(refreshedKeyCheckbox).toBeEnabled();
    await clickDonationCheckbox(user, refreshedKeyCheckbox);
    await clickDonationCheckbox(user, donationCheckboxes()[1]);
    await declinePublicThanks(user);
    expect(screen.getByRole('button', { name: /submit for review/i })).toBeEnabled();
    expect(mutation.mutateAsync).toHaveBeenCalledTimes(1);
  });

  it('requires a nonblank description without losing selected keys or authorization', async () => {
    const mutation = successfulMutation();
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    const rendered = await renderWithProviders(
      withPickerChoices(<DonationComposer draftNamespace="account-9" />),
      { station: 'user', role: 'user' },
    );
    const checkboxes = donationCheckboxes();
    await clickDonationCheckbox(rendered.user, checkboxes[0]);
    await clickDonationCheckbox(rendered.user, checkboxes[1]);
    await declinePublicThanks(rendered.user);
    await rendered.user.click(screen.getByRole('button', { name: /submit for review/i }));
    expect(mutation.mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: /donation description/i })).toBeRequired();
    expect(screen.getByRole('textbox', { name: /donation description/i })).toBeInvalid();
    await rendered.user.type(screen.getByRole('textbox', { name: /donation description/i }), '   ');
    await rendered.user.click(screen.getByRole('button', { name: /submit for review/i }));
    expect(mutation.mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/description is required/i);
    expect(checkboxes[0]).toBeChecked();
    expect(checkboxes[1]).toBeChecked();
    await rendered.user.clear(screen.getByRole('textbox', { name: /donation description/i }));
    await rendered.user.type(
      screen.getByRole('textbox', { name: /donation description/i }),
      'A shared endpoint',
    );
    expect(screen.queryByText(charityCopy.descriptionInvalid)).toBeNull();
    await rendered.user.click(screen.getByRole('button', { name: /submit for review/i }));
    await waitFor(() =>
      expect(mutation.mutateAsync).toHaveBeenCalledWith({
        description: 'A shared endpoint',
        keys: [
          {
            endpointKeyId: '61',
            nativeServices: [...protocolServices],
            credentialId: '81',
            credentialVersion: '1',
            grantRevision: '1',
            expiresAt: null,
            failureDisableThreshold: '10',
          },
        ],
        ownershipAuthorized: true,
        discordPublicThanks: false,
      }),
    );
    expect(rendered.container.querySelector('input[type="password"]')).toBeNull();
    expect(rendered.container.querySelector('input[type="url"]')).toBeNull();
  });

  it('preserves the safe draft while an ineligible cross-page choice becomes eligible', async () => {
    const mutation = successfulMutation();
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    sessionStorage.setItem(
      'nonbiri:charity-donation-draft:v1:account-10',
      JSON.stringify({ description: 'return-safe draft' }),
    );
    const rendered = await renderWithProviders(
      withPickerChoices(<DonationComposer draftNamespace="account-10" />, [
        { ...choices[0], eligibility: 'already_donated' },
      ]),
      { station: 'user', role: 'user' },
    );
    expect(screen.getByRole('textbox', { name: /donation description/i })).toHaveValue(
      'return-safe draft',
    );
    rendered.rerender(withPickerChoices(<DonationComposer draftNamespace="account-10" />));
    expect(screen.getByRole('textbox', { name: /donation description/i })).toHaveValue(
      'return-safe draft',
    );
    expect(rendered.container.querySelector('input[type="password"]')).toBeNull();
  });

  it('keeps all protocol services and the exact catalog snapshot across mainstream key reselection', async () => {
    const mutation = successfulMutation();
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    const source = {
      id: '51',
      connection_id: '2',
      name: 'Catalog',
      base_url: 'https://catalog.example/models',
      models_url: 'https://catalog.example/models',
      list_format: 'openai',
      credential_id: '81',
      credential_version: '1',
      revision: '3',
      discovery_source_revision: '7',
      enabled: true,
      credential_available: true,
      state: 'succeeded',
      checked_at: 1,
      safe_class: 'none',
      safe_diag: '',
      created_at: 1,
      updated_at: 2,
    };
    installJsonFetchFixtures([{ method: 'GET', path: '/api/discovery-sources/51', body: source }]);
    const choice = {
      ...mainstreamChoice,
      key: { ...mainstreamChoice.key, discoverySourceId: '51' },
    };
    const rendered = await renderWithProviders(
      withPickerChoices(<DonationComposer draftNamespace="mainstream-defaults" />, [choice]),
      { station: 'user', role: 'user' },
    );
    await rendered.user.click(
      screen.getByRole('button', { name: charityCopy.presentation.openPicker }),
    );
    await rendered.user.click(screen.getByLabelText('Select resource key 62'));
    expect(screen.queryByRole('checkbox', { name: 'Chat completions' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Responses' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Share this catalog' })).toBeNull();
    await rendered.user.click(screen.getByLabelText('Select resource key 62'));
    await rendered.user.click(screen.getByLabelText('Select resource key 62'));
    await rendered.queryClient.invalidateQueries({ queryKey: ['user'] });
    expect(screen.getByLabelText('Select resource key 62')).toBeChecked();
    await rendered.user.type(
      screen.getByRole('textbox', { name: /donation description/i }),
      'Share selected services',
    );
    await declinePublicThanks(rendered.user);
    await rendered.user.click(screen.getByLabelText(charityCopy.ownershipAuthorization));
    await rendered.user.click(screen.getByRole('button', { name: /submit for review/i }));
    await waitFor(() =>
      expect(mutation.mutateAsync).toHaveBeenCalledWith({
        description: 'Share selected services',
        ownershipAuthorized: true,
        discordPublicThanks: false,
        keys: [
          {
            endpointKeyId: '62',
            nativeServices: [...protocolServices],
            credentialId: '81',
            credentialVersion: '1',
            grantRevision: '1',
            expiresAt: null,
            failureDisableThreshold: '10',
          },
        ],
      }),
    );
  });

  it('uses all protocol services for mainstream and custom donations without a catalog', async () => {
    const mutation = successfulMutation();
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    const rendered = await renderWithProviders(
      withPickerChoices(<DonationComposer draftNamespace="defaults-without-catalog" />, [
        mainstreamChoice,
        choices[0],
      ]),
      { station: 'user', role: 'user' },
    );
    await rendered.user.click(
      screen.getByRole('button', { name: charityCopy.presentation.openPicker }),
    );
    await rendered.user.click(screen.getByLabelText('Select resource key 62'));
    expect(screen.queryByRole('checkbox', { name: 'Responses' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Share this catalog' })).toBeNull();
    await rendered.user.click(screen.getByLabelText('Select resource key 62'));
    await rendered.user.click(screen.getByLabelText('Select resource key 61'));
    expect(screen.getByLabelText('Select resource key 61')).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: 'Chat completions' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Responses' })).not.toBeInTheDocument();
    await rendered.user.type(
      screen.getByRole('textbox', { name: /donation description/i }),
      'Share authorized services',
    );
    await declinePublicThanks(rendered.user);
    await rendered.user.click(screen.getByLabelText(charityCopy.ownershipAuthorization));
    await rendered.user.click(screen.getByRole('button', { name: /submit for review/i }));
    await waitFor(() =>
      expect(mutation.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          keys: [
            expect.objectContaining({
              endpointKeyId: '61',
              nativeServices: [...protocolServices],
              credentialId: '81',
              credentialVersion: '1',
              grantRevision: '1',
            }),
          ],
        }),
      ),
    );
  });

  it('requires a pure mainstream channel or a custom-only selection', async () => {
    const mutation = successfulMutation();
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    const rendered = await renderWithProviders(
      withPickerChoices(<DonationComposer draftNamespace="account-mainstream-mixed" />, [
        choices[0],
        mainstreamChoice,
      ]),
      { station: 'user', role: 'user' },
    );
    const checkboxes = donationCheckboxes();
    await clickDonationCheckbox(rendered.user, checkboxes[0]);
    await clickDonationCheckbox(rendered.user, checkboxes[1]);
    await declinePublicThanks(rendered.user);
    await clickDonationCheckbox(rendered.user, checkboxes[2]);
    await rendered.user.click(screen.getByRole('button', { name: /submit for review/i }));
    expect(mutation.mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('blocks a cross-channel mainstream selection before submission', async () => {
    const mutation = successfulMutation();
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    const rendered = await renderWithProviders(
      withPickerChoices(<DonationComposer draftNamespace="account-mainstream-cross-channel" />, [
        mainstreamChoice,
        otherMainstreamChoice,
      ]),
      { station: 'user', role: 'user' },
    );
    const checkboxes = donationCheckboxes();
    await clickDonationCheckbox(rendered.user, checkboxes[0]);
    await clickDonationCheckbox(rendered.user, checkboxes[1]);
    await declinePublicThanks(rendered.user);
    await clickDonationCheckbox(rendered.user, checkboxes[2]);
    await rendered.user.click(screen.getByRole('button', { name: /submit for review/i }));
    expect(mutation.mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('batch fills only untouched expiry and threshold fields after the individual clocks hydrate', async () => {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const local = '2030-01-01T01:00:00';
    const instant = Math.floor(new Date(2030, 0, 1, 1).getTime() / 1000);
    installJsonFetchFixtures([
      {
        method: 'GET',
        path: '/api/time-zones',
        body: { version: 'go1.26.6-zoneinfo', zones: [...new Set([timeZone, 'UTC'])].sort() },
      },
      {
        method: 'GET',
        path: '/api/time/resolve?' + new URLSearchParams({ local, time_zone: timeZone }),
        body: {
          instant,
          local,
          time_zone: timeZone,
          offset_seconds: Date.parse(local + 'Z') / 1000 - instant,
          adjustment: 'none',
        },
      },
    ]);
    const second = { ...choices[0], key: { ...choices[0].key, id: '62' } };
    const mutation = successfulMutation();
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    const view = await renderWithProviders(
      withPickerChoices(<DonationComposer draftNamespace="bulk-choices" />, [choices[0], second]),
      { station: 'user', role: 'user' },
    );
    for (const id of ['61', '62'])
      await clickDonationCheckbox(view.user, screen.getByLabelText('Select resource key ' + id));
    const keyRow = (id: string) =>
      view.container.querySelector<HTMLElement>('[id$="-options-' + id + '"]')!;
    const first = keyRow('61'),
      next = keyRow('62');
    await view.user.click(first.querySelector('summary')!);
    const threshold = (element: HTMLElement) =>
      within(element).getByRole('textbox', { name: 'Consecutive failure disable threshold' });
    const overflow = '1'.repeat(40);
    await view.user.clear(threshold(first));
    await view.user.paste(overflow);
    expect(threshold(first)).toHaveValue(overflow);
    expect(threshold(first)).toHaveAccessibleDescription(/340282366920938463463374607431768211455/);
    await view.user.clear(threshold(first));
    await view.user.type(threshold(first), '4');
    const bulk = screen.getByText('Fill selected keys').closest('details')!;
    await view.user.click(bulk.querySelector('summary')!);
    await view.user.clear(threshold(bulk));
    await view.user.paste(overflow);
    expect(threshold(bulk)).toHaveValue(overflow);
    expect(within(bulk).getByRole('button', { name: 'Apply failure threshold' })).toBeDisabled();
    await view.user.clear(threshold(bulk));
    await view.user.type(threshold(bulk), '7');
    await view.user.click(within(bulk).getByRole('button', { name: 'Apply failure threshold' }));
    const expiry = (element: Element) =>
      element.querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
    await view.user.type(expiry(bulk), '2030-01-01T01:00');
    await waitFor(() =>
      expect(within(bulk).getByRole('button', { name: 'Apply expiry' })).toBeEnabled(),
    );
    await view.user.click(within(bulk).getByRole('button', { name: 'Apply expiry' }));
    expect(expiry(first)).toHaveValue('2030-01-01T01:00');
    expect(expiry(next)).toHaveValue('2030-01-01T01:00');
    await view.user.clear(expiry(first));
    await view.user.click(within(bulk).getByRole('button', { name: 'Apply expiry' }));
    expect(expiry(first)).toHaveValue('');
    expect(expiry(next)).toHaveValue('2030-01-01T01:00');
    expect(threshold(first)).toHaveValue('4');
    await view.user.click(next.querySelector('summary')!);
    expect(threshold(next)).toHaveValue('7');
    expect(mutation.mutateAsync).not.toHaveBeenCalled();
  });

  it('submits one local expiry per selected key using the server resolution', async () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const local = '2030-01-01T00:00:00';
    const instant = Math.floor(new Date(2030, 0, 1).getTime() / 1000);
    installJsonFetchFixtures([
      {
        method: 'GET',
        path: '/api/time-zones',
        body: { version: 'go1.26.6-zoneinfo', zones: [...new Set([zone, 'UTC'])].sort() },
      },
      {
        method: 'GET',
        path: `/api/time/resolve?${new URLSearchParams({ local, time_zone: zone })}`,
        body: {
          instant,
          local,
          time_zone: zone,
          offset_seconds: Date.parse(`${local}Z`) / 1000 - instant,
          adjustment: 'none',
        },
      },
    ]);
    const mutation = successfulMutation();
    vi.mocked(economyQueries.useCreateDonation).mockReturnValue(mutation as never);
    const rendered = await renderWithProviders(
      withPickerChoices(<DonationComposer draftNamespace="account-key-expiry" />, [choices[0]]),
      { station: 'user', role: 'user' },
    );
    await rendered.user.type(
      screen.getByRole('textbox', { name: /donation description/i }),
      'Shared resource',
    );
    const checkboxes = donationCheckboxes();
    await clickDonationCheckbox(rendered.user, checkboxes[0]);
    const expiry = rendered.container.querySelector('input[type="datetime-local"]');
    if (!expiry) throw new Error('expiry control not rendered');
    await rendered.user.type(expiry, '2030-01-01T00:00');
    expect(checkboxes[0]).toBeChecked();
    await clickDonationCheckbox(rendered.user, checkboxes[1]);
    await declinePublicThanks(rendered.user);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /submit for review/i })).toBeEnabled(),
    );
    await rendered.user.click(screen.getByRole('button', { name: /submit for review/i }));
    await waitFor(() =>
      expect(mutation.mutateAsync).toHaveBeenCalledWith({
        description: 'Shared resource',
        keys: [
          {
            endpointKeyId: '61',
            nativeServices: [...protocolServices],
            credentialId: '81',
            credentialVersion: '1',
            grantRevision: '1',
            expiresAt: instant,
            failureDisableThreshold: '10',
          },
        ],
        ownershipAuthorized: true,
        discordPublicThanks: false,
      }),
    );
  });

  it('shows the account-level key overview with local blocked and ended filters', async () => {
    const key = {
      id: '51',
      endpointKeyId: '61',
      displayHead: 'sk-head',
      displayTail: 'available-tail',
      source: {
        kind: 'custom' as const,
        baseUrl: 'https://safe.example.test/v1',
        connectorType: 'openai-compatible',
      },
      physicalEnabled: true,
      charityState: 'available' as const,
      rateLimitedUntil: null,
      limits: { price: '5', calls: '6', tokens: '7' },
      usage: {
        priceUsed: '1',
        priceInflight: '2',
        callsUsed: '3',
        callsInflight: '4',
        tokensUsed: '5',
        tokensInflight: '6',
      },
      tokenReserve: 8,
      expiresAt: 1_900_000_000,
      failureDisableThreshold: '10',
      smartBackoff: null,
      streak: { generation: '2', count: '3', failureDisabled: false },
      endedReason: null,
    } satisfies DonationKey;
    const blocked = {
      ...key,
      id: '52',
      displayTail: 'blocked-tail',
      physicalEnabled: false,
      charityState: 'disabled' as const,
      streak: { ...key.streak, failureDisabled: true },
    };
    const ended = {
      ...key,
      id: '53',
      displayTail: 'ended-tail',
      charityState: 'ended' as const,
      expiresAt: null,
      endedReason: 'withdrawn' as const,
    };
    const donation: Donation = {
      id: '41',
      status: 'approved',
      revision: '9',
      description: 'overview donation',
      reviewResult: { decision: 'approve', reason: 'ok', reviewedAt: 1_788_100_005 },
      keys: [key, blocked, ended],
      createdAt: 1_788_100_000,
      updatedAt: 1_788_100_010,
    };
    vi.mocked(economyQueries.useEditDonation).mockReturnValue(successfulMutation() as never);
    vi.mocked(economyQueries.useWithdrawDonation).mockReturnValue(successfulMutation() as never);
    vi.mocked(economyQueries.useTerminateDonation).mockReturnValue(successfulMutation() as never);
    const rendered = await renderWithProviders(<DonationKeyOverview donations={[donation]} />, {
      station: 'user',
      role: 'user',
    });
    expect(rendered.container.innerHTML).not.toContain('61');
    expect(screen.getByText('sk-head…available-tail')).toBeInTheDocument();
    expect(screen.getByText('sk-head…blocked-tail')).toBeInTheDocument();
    expect(screen.getByText('sk-head…ended-tail')).toBeInTheDocument();
    await rendered.user.selectOptions(screen.getByRole('combobox'), 'blocked');
    expect(screen.queryByText('sk-head…available-tail')).not.toBeInTheDocument();
    expect(screen.getByText('sk-head…blocked-tail')).toBeInTheDocument();
    await rendered.user.selectOptions(screen.getByRole('combobox'), 'ended');
    expect(screen.queryByText('sk-head…blocked-tail')).not.toBeInTheDocument();
    expect(screen.getByText('sk-head…ended-tail')).toBeInTheDocument();
  });

  it('keeps physical, failure, quota and temporary rate-limit states visibly separate', async () => {
    const key: DonationKey = {
      id: '51',
      endpointKeyId: '61',
      displayHead: 'sk-head',
      displayTail: 'tail',
      source: {
        kind: 'custom',
        baseUrl: 'https://api.example.test/v1',
        connectorType: 'openai-compatible',
      },
      physicalEnabled: false,
      charityState: 'disabled',
      rateLimitedUntil: 1_900_000_000,
      limits: { price: null, calls: null, tokens: null },
      usage: {
        priceUsed: '0',
        priceInflight: '0',
        callsUsed: '0',
        callsInflight: '0',
        tokensUsed: '0',
        tokensInflight: '0',
      },
      tokenReserve: 0,
      expiresAt: null,
      failureDisableThreshold: '10',
      smartBackoff: null,
      streak: { generation: '1', count: '10', failureDisabled: true },
      endedReason: null,
    };
    const rendered = await renderWithProviders(<DonationKeyPanel donationKey={key} />, {
      station: 'user',
      role: 'user',
    });
    expect(screen.getByText(charityCopy.physicalDisabled)).toBeInTheDocument();
    expect(screen.getByText(charityCopy.keyState.failure_disabled)).toBeInTheDocument();
    expect(screen.getByText('Upstream wait')).toBeInTheDocument();
    rendered.rerender(
      <DonationKeyPanel
        accountID="1"
        donationKey={{ ...key, endpointId: '11', endpointKeyId: '21' }}
      />,
    );
    expect(
      screen.getByRole('link', { name: userEn.user.charity.editSharedKeyLimits }),
    ).toHaveAttribute('href', '/endpoints/11?focus_key_id=21&edit_key=1');
    rendered.rerender(
      <DonationKeyPanel
        donationKey={{
          ...key,
          physicalEnabled: true,
          charityState: 'exhausted',
          limits: { price: '0', calls: '0', tokens: '0' },
          failureDisableThreshold: '10',
          smartBackoff: null,
          streak: { generation: '1', count: '0', failureDisabled: false },
        }}
      />,
    );
    expect(screen.getByText('The limit is 0 for credits, calls, and total tokens.')).toBeVisible();
    expect(screen.getByText(charityCopy.keyState.exhausted)).toBeVisible();
    rendered.rerender(
      <DonationKeyPanel
        donationKey={{
          ...key,
          physicalEnabled: true,
          charityState: 'exhausted',
          limits: {
            price: '0.3',
            calls: '0',
            tokens: null,
            inputTokens: '9007199254740993',
            outputTokens: '9',
          },
          usage: {
            ...key.usage,
            priceUsed: '0.1',
            priceInflight: '0.2',
            inputTokensUsed: '9007199254740992',
            inputTokensInflight: '1',
            outputTokensUsed: '9',
          },
          streak: { generation: '1', count: '2', failureDisabled: false },
        }}
      />,
    );
    const notice = screen.getByText(/The limit is 0 for calls\./);
    expect(notice).toHaveTextContent('The full quota for output tokens has been used.');
    expect(notice).toHaveTextContent(
      'Pending requests hold the remaining quota for credits and input tokens.',
    );
    expect(screen.getByText('No pause due to failures')).toBeInTheDocument();
    expect(screen.queryByText(charityCopy.keyState.available)).not.toBeInTheDocument();
    expect(screen.getByText('Upstream wait')).toBeInTheDocument();
    rendered.rerender(
      <DonationKeyPanel
        donationKey={{
          ...key,
          physicalEnabled: true,
          charityState: 'rate_limited',
          rateLimitedUntil: 1_900_000_000,
          streak: { generation: '1', count: '0', failureDisabled: false },
        }}
      />,
    );
    expect(screen.getByText(charityCopy.keyState.rate_limited)).toBeInTheDocument();
    expect(screen.queryByText(/Pending requests hold/)).not.toBeInTheDocument();
    expect(screen.getByText(/Expected recovery:/)).toBeInTheDocument();
    expect(screen.queryByText(charityCopy.physicalDisabled)).not.toBeInTheDocument();
    expect(screen.queryByText(charityCopy.keyState.disabled)).not.toBeInTheDocument();
    rendered.rerender(<DonationKeyPanel donationKey={{ ...key, rateLimitedUntil: null }} />);
    expect(screen.queryByRole('region', { name: 'Recovery status' })).not.toBeInTheDocument();
    expect(screen.queryByText('Recovery status')).not.toBeInTheDocument();
  });

  it('shows the recorded decision without an empty review disclosure', async () => {
    vi.mocked(economyQueries.useEditDonation).mockReturnValue(successfulMutation() as never);
    vi.mocked(economyQueries.useWithdrawDonation).mockReturnValue(successfulMutation() as never);
    vi.mocked(economyQueries.useTerminateDonation).mockReturnValue(successfulMutation() as never);
    const historical: Donation = {
      id: '41',
      status: 'approved',
      revision: '2',
      description: 'Earlier review',
      keys: [],
      createdAt: 1788100000,
      updatedAt: 1788100001,
      reviewResult: { decision: 'approve', reason: '', reviewedAt: 1788100001 },
    };
    const view = await renderWithProviders(
      <DonationCard donation={historical} showDetailLink={false} />,
      { station: 'user', role: 'user' },
    );
    expect(screen.getByText(charityCopy.reviewResult).closest('.detail-row')).toHaveTextContent(
      charityCopy.status.approved,
    );
    expect(view.container.querySelector('details.economy-review-result')).not.toBeInTheDocument();
    expect(screen.queryByText(charityCopy.presentation.modelSetupHelp)).not.toBeInTheDocument();
  });

  it.each([
    ['list card', true],
    ['detail card', false],
  ])(
    'unlocks a 409 edit on a same-value authority GET in the %s',
    async (_label, showDetailLink) => {
      const conflict = createMutation(new ApiError('conflict', 'revision changed', 409));
      conflict.reconcileError = new ApiError('network_error', 'refresh failed', 0);
      vi.mocked(economyQueries.useEditDonation).mockReturnValue(conflict as never);
      vi.mocked(economyQueries.useWithdrawDonation).mockReturnValue(successfulMutation() as never);
      vi.mocked(economyQueries.useTerminateDonation).mockReturnValue(successfulMutation() as never);
      const donation: Donation = {
        id: '41',
        status: 'pending',
        revision: '9',
        description: 'original draft',
        reviewResult: null,
        keys: [],
        createdAt: 1_788_100_000,
        updatedAt: 1_788_100_010,
      };
      const rendered = await renderWithProviders(
        <DonationCard donation={donation} showDetailLink={showDetailLink} />,
        { station: 'user', role: 'user' },
      );
      expect(screen.queryByText(charityCopy.presentation.modelSetupHelp)).not.toBeInTheDocument();
      await rendered.user.click(screen.getByRole('button', { name: /edit/i }));
      const description = screen.getByRole('textbox', { name: /donation description/i });
      await rendered.user.clear(description);
      await rendered.user.type(description, 'preserved safe edit');
      await rendered.user.click(screen.getByRole('button', { name: /save/i }));
      expect(conflict.mutateAsync).toHaveBeenCalledWith({
        id: '41',
        description: 'preserved safe edit',
        expectedRevision: '9',
      });
      expect(screen.getByRole('button', { name: /working/i })).toBeDisabled();
      await rendered.user.click(screen.getByRole('button', { name: /retry/i }));
      expect(conflict.retryReconcile).toHaveBeenCalledTimes(1);
      expect(conflict.mutateAsync).toHaveBeenCalledTimes(1);
      conflict.reconcileGeneration = 1;
      conflict.reconcileError = null;
      rendered.rerender(<DonationCard donation={donation} showDetailLink={showDetailLink} />);
      expect(screen.getByRole('textbox', { name: /donation description/i })).toHaveValue(
        'preserved safe edit',
      );
      expect(screen.getByRole('button', { name: /save/i })).toBeEnabled();
      expect(screen.getByText(charityCopy.mutationReconciled)).toBeInTheDocument();
    },
  );

  it.each([
    ['withdraw', 'pending'],
    ['terminate', 'approved'],
  ] as const)(
    'keeps %s locked when its GET fails and unlocks on a same-value successful GET',
    async (operation, status) => {
      const rejected = createMutation(new ApiError('network_error', 'response lost', 0));
      rejected.reconcileError = new ApiError('network_error', 'refresh failed', 0);
      vi.mocked(economyQueries.useEditDonation).mockReturnValue(successfulMutation() as never);
      vi.mocked(economyQueries.useWithdrawDonation).mockReturnValue(
        (operation === 'withdraw' ? rejected : successfulMutation()) as never,
      );
      vi.mocked(economyQueries.useTerminateDonation).mockReturnValue(
        (operation === 'terminate' ? rejected : successfulMutation()) as never,
      );
      const donation: Donation = {
        id: operation === 'withdraw' ? '42' : '43',
        status,
        revision: '9',
        description: 'unchanged authority',
        reviewResult: null,
        keys: [],
        createdAt: 1_788_100_000,
        updatedAt: 1_788_100_010,
      };
      const rendered = await renderWithProviders(<DonationCard donation={donation} />, {
        station: 'user',
        role: 'user',
      });
      const operationLabel = charityCopy[operation];
      await rendered.user.click(screen.getByRole('button', { name: operationLabel }));
      const operationButtons = screen.getAllByRole('button', {
        name: operationLabel,
      });
      await rendered.user.click(operationButtons[operationButtons.length - 1]);
      await waitFor(() => expect(rejected.mutateAsync).toHaveBeenCalledTimes(1));
      const retryLabel =
        operation === 'withdraw' ? charityCopy.retryWithdraw : charityCopy.retryTerminate;
      await waitFor(() => expect(screen.getByRole('button', { name: retryLabel })).toBeDisabled());
      await rendered.user.click(screen.getByRole('button', { name: 'Retry' }));
      expect(rejected.retryReconcile).toHaveBeenCalledTimes(1);
      expect(rejected.mutateAsync).toHaveBeenCalledTimes(1);

      rejected.reconcileGeneration = 1;
      rejected.reconcileError = null;
      rendered.rerender(<DonationCard donation={donation} />);
      const retryAction = screen.getByRole('button', { name: retryLabel });
      expect(retryAction).toBeEnabled();
      expect(screen.getByText(charityCopy.retryDecisionHelp)).toBeVisible();
      rejected.checkForRetry.mockResolvedValueOnce(false);
      await rendered.user.click(retryAction);
      const dialog = screen.getByRole('alertdialog');
      expect(dialog).toHaveTextContent(charityCopy.retryDecisionHelp);
      await rendered.user.click(within(dialog).getByRole('button', { name: retryLabel }));
      expect(rejected.checkForRetry).toHaveBeenCalledTimes(1);
      expect(rejected.mutateAsync).toHaveBeenCalledTimes(1);
    },
  );
});
