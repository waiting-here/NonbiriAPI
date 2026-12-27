import { CreditText } from '@shared/components/CreditText';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { shouldRetry } from '@shared/query/client';
import { Link, useNavigate } from 'react-router';
import { Card, ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { Field } from '@shared/components/ui/Field';
import { WrappingSelect } from '@shared/components/ui/WrappingSelect';
import { Note } from '@shared/components/ui/Note';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { responseOutcomeUnknown } from '@shared/operations/api';
import {
  captureStationSession,
  stationSessionMatches,
  StationSessionChangedError,
} from '@shared/charityManagement';
import { directions, directionUnits, unitsToNatural, type Direction } from '@shared/lakenotes/api';
import { GameWallets } from '../../games/common/GameWallets';
import { formatCredits } from '../../games/common/strict';
import { UserPageGate } from '../../components/UserPageGate';
import { coreKeys } from '../../features/core/queries';
import { useUserSession } from '../../data';
import { economySessionRequest } from '../../features/economy/queries';
import { type Action } from './rules';
import { LakeController } from './controller';
import type { LakeBridge } from './native.mjs';
import { castProgress } from './progress';
import { NativeLake } from './NativeLake';
import { nativeEnglish } from './native-language';
import { useLakeCopy, type LakeText } from './copy';
import {
  act,
  claimCollection,
  checkpoint,
  controlCast,
  controlInput,
  exchange,
  getCast,
  getProfile,
  getQuote,
  lakeKeys,
  LakeRulesChanged,
  startCast,
  terminalPhase,
  type CastResult,
  type ControlInput,
  type ProfileView,
  type Quote,
} from './api';

import '../../games/games.css';
import './platform.css';

function RulesReload({ text }: { text: LakeText }) {
  return (
    <Note
      tone="warn"
      action={
        <button
          type="button"
          className="nb-btn nb-btn--secondary"
          onClick={() => window.location.reload()}
        >
          {text('reloadPage')}
        </button>
      }
    >
      {text('rulesChanged')}
    </Note>
  );
}

export function LakeExchange({
  view,
  account,
  text,
  onRulesChanged,
  refreshing = false,
  fishing = false,
}: {
  refreshing?: boolean;
  fishing?: boolean;
  onRulesChanged?: () => void;
  view: ProfileView;
  account: string;
  text: LakeText;
}) {
  const client = useQueryClient(),
    formatTime = useDateTimeFormatter(),
    settings = view.settings;
  const enabled = directions.filter((d) => settings.exchanges[d].enabled);
  const [selected, setDirection] = useState<Direction | undefined>(enabled[0]),
    [quantity, setQuantity] = useState('1'),
    [proposal, setProposal] = useState<Quote | null>(null),
    [receipt, setReceipt] = useState<Quote | null>(null),
    [error, setError] = useState<unknown>(null),
    [quoting, setQuoting] = useState(false);
  const direction = selected ?? enabled[0];
  const available = direction !== undefined && enabled.includes(direction);
  const validQuantity = /^[1-9][0-9]{0,38}$/.test(quantity);
  const operation = useRetainedOperation(
    async (input: Parameters<typeof exchange>[0], key, context) => {
      const result = await exchange(input, key, { signal: context.signal });
      context.commit(() => {
        // Replaying a receipt can return an earlier snapshot. Keep the receipt
        // while the separate refresh below reads the current game and balance.
        client.setQueryData<ProfileView>(lakeKeys(account), (current) =>
          !current || current.revision === input.expected_profile_revision
            ? result.profile
            : current,
        );
        setReceipt(result.receipt);
        setProposal(null);
      });
      return result;
    },
    async (_input, error, context) => {
      if (error instanceof LakeRulesChanged) {
        context.commit(() => onRulesChanged?.());
        return;
      }
      if (!error || !responseOutcomeUnknown(error))
        await context.commit(async () => {
          if (error) setProposal(null);
          await client.invalidateQueries({ queryKey: lakeKeys(account) });
        });
    },
    ['user', 'lake-notes'],
  );
  const unknown = operation.outcome === 'unknown',
    locked = operation.isPending || unknown;
  const current = (item: Quote) =>
    item.direction === direction &&
    item.quantity === quantity &&
    item.settings_revision === settings.revision &&
    item.profile_revision === view.revision;
  const stale = proposal && !unknown && (!current(proposal) || !available);
  const quote = stale ? null : proposal;
  const resetPreview = () => {
    operation.reset();
    setProposal(null);
    setError(null);
    setReceipt(null);
  };
  const disabled = refreshing || view.readonly || !available || quoting;
  const preview = async () => {
    if (locked || disabled || !validQuantity) return;
    // Preserve the space below the form while the next quote loads. Shrinking
    // a page scrolled to the end would move the button between clicks.
    setQuoting(true);
    try {
      const result = await economySessionRequest(
        client,
        () => getQuote({ direction, quantity }),
        account,
      );
      // A different tab may have saved or changed the rate since the form opened.
      // A slow preview is never enough to replace a more recent profile.
      if (
        result.settings_revision !== settings.revision ||
        result.profile_revision !== view.revision ||
        result.wallet.general_milli !== view.wallet.general_milli ||
        result.wallet.game_milli !== view.wallet.game_milli
      )
        await client.invalidateQueries({ queryKey: lakeKeys(account) });
      resetPreview();
      setProposal(result);
    } catch (e) {
      resetPreview();
      setError(e);
    } finally {
      setQuoting(false);
    }
  };
  const confirm = () => {
    if (unknown && operation.variables) {
      operation.mutate(operation.variables);
      return;
    }
    if (!quote || disabled || locked || insufficientAllowance) return;
    operation.mutate({
      direction: quote.direction,
      quantity: quote.quantity,
      expected_settings_revision: quote.settings_revision,
      expected_profile_revision: quote.profile_revision,
    });
  };
  if (operation.error instanceof LakeRulesChanged) return <RulesReload text={text} />;
  if (!enabled.length && !unknown && !receipt) return null;
  const insufficientAllowance =
    quote?.daily_source_remaining != null &&
    BigInt(quote.source_amount) > BigInt(quote.daily_source_remaining);
  const summary = receipt ?? quote;
  const pair = summary ? directionUnits[summary.direction] : null;
  const allowance = summary && !unknown && current(summary) ? summary : null;
  const allowanceUnit = allowance ? directionUnits[allowance.direction][0] : null;
  const rate = available && !unknown ? settings.exchanges[direction] : null;
  const rateUnits = rate ? directionUnits[direction] : null;
  const conflict = stale || operation.outcome === 'conflict';
  const sourceBalance = rateUnits
    ? rateUnits[0] === 'coins'
      ? view.profile.coins
      : view.wallet[rateUnits[0] === 'general' ? 'general_milli' : 'game_milli']
    : null;
  return (
    <Card className="lake-exchange">
      <h2>{text('exchangeHeading')}</h2>
      {rate && rateUnits ? (
        <p>
          <CreditText
            wrapThousands
            i18nKey="user.lakeNotes.exchangeHelp"
            amounts={{
              sourceAmount: formatCredits(unitsToNatural(rate.source_amount, rateUnits[0])),
              targetAmount: formatCredits(unitsToNatural(rate.target_amount, rateUnits[1])),
            }}
            values={{ sourceUnit: text(rateUnits[0]), targetUnit: text(rateUnits[1]) }}
          />
        </p>
      ) : null}
      {rateUnits && sourceBalance !== null ? (
        <p className="lake-source-balance">
          <CreditText
            wrapThousands
            i18nKey="user.lakeNotes.sourceBalance"
            amounts={{ amount: formatCredits(unitsToNatural(sourceBalance, rateUnits[0])) }}
            values={{ unit: text(rateUnits[0]) }}
          />
        </p>
      ) : null}
      {rate && rateUnits ? (
        rate.daily_source_limit ? (
          <p>
            <CreditText
              wrapThousands
              i18nKey="user.lakeNotes.dailyLimit"
              amounts={{
                amount: formatCredits(unitsToNatural(rate.daily_source_limit, rateUnits[0])),
              }}
              values={{ unit: text(rateUnits[0]) }}
            />
          </p>
        ) : (
          <p>{text('dailyUnlimited')}</p>
        )
      ) : null}
      <form
        className="lake-form"
        aria-busy={quoting || undefined}
        onChange={resetPreview}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void preview();
        }}
      >
        <fieldset disabled={locked || refreshing || view.readonly}>
          <Field label={text('direction')}>
            {(props) => (
              <WrappingSelect
                {...props}
                value={direction ?? ''}
                disabled={quoting}
                options={[
                  ...(!available && direction
                    ? [{ value: direction, label: text(direction), disabled: true }]
                    : []),
                  ...enabled.map((d) => ({ value: d, label: text(d) })),
                ]}
                onChange={(e) => setDirection(e.target.value as Direction)}
              />
            )}
          </Field>
          <Field label={text('batches')} error={validQuantity ? undefined : text('batchInvalid')}>
            {(props) => (
              <input
                {...props}
                inputMode="numeric"
                value={quantity}
                readOnly={quoting}
                onChange={(e) => setQuantity(e.target.value)}
                required
              />
            )}
          </Field>
          <button
            type="submit"
            className="nb-btn nb-btn--secondary"
            disabled={!available || !validQuantity}
            aria-disabled={quoting || undefined}
            aria-busy={quoting || undefined}
          >
            {text('quote')}
          </button>
        </fieldset>
      </form>
      {summary && pair ? (
        <p className="lake-quote" role="status">
          <CreditText
            wrapThousands
            i18nKey={receipt ? 'user.lakeNotes.receiptAmounts' : 'user.lakeNotes.quoteAmounts'}
            amounts={{
              sourceAmount: formatCredits(unitsToNatural(summary.source_amount, pair[0])),
              targetAmount: formatCredits(unitsToNatural(summary.target_amount, pair[1])),
            }}
            values={{ sourceUnit: text(pair[0]), targetUnit: text(pair[1]) }}
          />
        </p>
      ) : null}
      {allowance && allowanceUnit && allowance.daily_source_remaining != null ? (
        <div className="lake-daily-allowance">
          <p>
            <CreditText
              wrapThousands
              i18nKey="user.lakeNotes.dailyRemaining"
              amounts={{
                amount: formatCredits(
                  unitsToNatural(allowance.daily_source_remaining, allowanceUnit),
                ),
              }}
              values={{ unit: text(allowanceUnit) }}
            />
          </p>
          <p>
            {text('dailyReset', { time: formatTime(allowance.daily_reset_at) })
              .split(/([/-])(?=\d)/u)
              .map((part, index) => (
                <Fragment key={index}>
                  {part}
                  {part === '/' || part === '-' ? <wbr /> : null}
                </Fragment>
              ))}
          </p>
          {insufficientAllowance ? <p role="status">{text('dailyLimitReached')}</p> : null}
        </div>
      ) : null}
      {error || operation.outcome === 'failed' ? (
        <ErrorState error={error ?? operation.error} />
      ) : null}
      {!locked &&
      !refreshing &&
      !view.readonly &&
      !receipt &&
      !error &&
      operation.outcome !== 'failed' ? (
        !available ? (
          <p role="status">{text('directionClosed')}</p>
        ) : conflict ? (
          <p role="status">{text(fishing ? 'exchangeFishing' : 'exchangeConflict')}</p>
        ) : !quote && validQuantity ? (
          <p className="lake-exchange-hint">{text('previewFirst')}</p>
        ) : null
      ) : null}
      {unknown ? <p role="status">{text('exchangeUnknown')}</p> : null}
      {receipt ? <p role="status">{text('exchangeSaved')}</p> : null}
      <button
        type="button"
        className="nb-btn nb-btn--primary"
        onClick={confirm}
        disabled={
          operation.isPending || (!unknown && (!quote || disabled || insufficientAllowance))
        }
      >
        {unknown ? text('retry') : text('exchangeConfirm')}
      </button>
    </Card>
  );
}

function LakeContent({ account }: { account: string }) {
  const navigate = useNavigate();
  const { t: text, language } = useLakeCopy(),
    client = useQueryClient();
  const query = useQuery({
    queryKey: lakeKeys(account),
    queryFn: ({ signal }) => economySessionRequest(client, () => getProfile({ signal }), account),
    retry: (count, error) => !(error instanceof LakeRulesChanged) && shouldRetry(count, error),
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });
  const controller = useMemo(() => {
    const subject = captureStationSession(client, 'steward').subject;
    const sessions = new WeakMap<CastResult, ReturnType<typeof captureStationSession>>();
    const request = async (call: () => Promise<CastResult>) => {
      // Session reads advance the request generation without changing accounts.
      // Bind each new checkpoint to the current session of this controller's owner.
      const station = captureStationSession(client, 'steward');
      if (station.subject !== subject || !stationSessionMatches(client, 'steward', station))
        throw new StationSessionChangedError();
      const result = await call();
      if (!stationSessionMatches(client, 'steward', station))
        throw new StationSessionChangedError();
      sessions.set(result, station);
      return result;
    };
    return new LakeController(
      {
        checkpoint: (id, input, key) => request(() => checkpoint(id, input, key)),
        pause: (id, input, key) => request(() => controlCast(id, 'pause', input, key)),
        read: (id) => request(() => getCast(id)),
      },
      (result) => {
        const savedSession = sessions.get(result);
        if (savedSession && stationSessionMatches(client, 'steward', savedSession))
          client.setQueryData(lakeKeys(account), result.profile);
      },
    );
  }, [account, client]);
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  useEffect(() => {
    controller.activate();
    return () => controller.dispose();
  }, [controller]);
  useEffect(() => {
    if (query.isSuccess && query.isFetchedAfterMount) controller.observe(query.data);
  }, [query.data, query.isSuccess, query.isFetchedAfterMount, controller]);
  const update = (view: ProfileView) => client.setQueryData(lakeKeys(account), view);
  const collection = useRetainedOperation(
    async (location: string, key, context) => {
      const result = await claimCollection(location, key, { signal: context.signal });
      context.commit(() => {
        update(result);
        void client.invalidateQueries({ queryKey: coreKeys.me(account) });
        void client.invalidateQueries({ queryKey: coreKeys.session, exact: true });
      });
      return result;
    },
    async (_input, error, context) => {
      if (error && !responseOutcomeUnknown(error)) await context.commit(() => query.refetch());
    },
    ['user', 'lake-notes'],
  );
  const action = useRetainedOperation(
    async (input: Parameters<typeof act>[0], key, context) => {
      const result = await act(input, key, { signal: context.signal });
      context.commit(() => update(result.profile));
      return result;
    },
    async (_input, error, context) => {
      if (!error || !responseOutcomeUnknown(error)) await context.commit(() => query.refetch());
    },
    ['user', 'lake-notes'],
  );
  // Only a new explicit cast or resume can undo a pause. Regaining focus
  // or checking the outcome of an earlier operation cannot grant control.
  const playRequested = useRef(false);
  const pause = () => {
    playRequested.current = false;
    void controller.pause().catch(() => undefined);
  };
  type StartControl =
    | { kind: 'start'; expected_profile_revision: string }
    | { kind: 'resume'; id: string; input: ControlInput };
  const control = useRetainedOperation(
    async (input: StartControl, key, context) => {
      const result = await (input.kind === 'start'
        ? startCast({ expected_profile_revision: input.expected_profile_revision }, key, {
            signal: context.signal,
          })
        : controlCast(input.id, 'resume', input.input, key, { signal: context.signal }));
      context.commit(() => {
        update(result.profile);
        controller.adopt(result, true);
        if (controller.snapshot().status !== 'running') return;
        if (!playRequested.current || document.hidden) pause();
        else document.querySelector<HTMLElement>('.lake-original .track')?.focus();
      });
      return result;
    },
    async (_input, error, context) => {
      if (error && !responseOutcomeUnknown(error)) await context.commit(() => query.refetch());
    },
    ['user', 'lake-notes'],
  );
  const [exchangeRulesChanged, setExchangeRulesChanged] = useState(false);
  const reload =
    exchangeRulesChanged ||
    [query.error, state.error, action.error, control.error, collection.error].some(
      (error) => error instanceof LakeRulesChanged,
    );
  // Keep the form and any unconfirmed exchange mounted during a temporary
  // refresh failure. A first load, access loss or rules change still replaces it.
  const refreshFailed =
    query.isRefetchError && query.isFetchedAfterMount && responseOutcomeUnknown(query.error);
  if (reload || query.isPending || (query.error && !refreshFailed) || !query.data)
    return (
      <div className="page lake-page">
        <PageHeader
          back={
            <Link className="game-back-link lake-back" to="/games">
              {text('back')}
            </Link>
          }
          title={text('title')}
        />
        {reload ? (
          <RulesReload text={text} />
        ) : query.isPending ? (
          <LoadingState />
        ) : (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        )}
      </div>
    );
  const view = query.data,
    unfinished = Boolean(view.cast && !terminalPhase(view.cast.phase));
  const locked =
    state.status === 'checking' ||
    collection.isPending ||
    collection.outcome === 'unknown' ||
    query.isFetching ||
    action.isPending ||
    action.outcome === 'unknown' ||
    control.isPending ||
    control.outcome === 'unknown';
  const blocked = view.readonly || unfinished || locked || refreshFailed;
  const onAction = async (input: Action) => {
    if (blocked) return;
    collection.reset();
    control.reset();
    return action.mutateAsync({ ...input, expected_profile_revision: view.revision });
  };
  const progress = state.result ? castProgress(state.status, view.readonly) : null;
  const hint = refreshFailed
    ? undefined
    : control.isPending
      ? control.variables?.kind === 'resume'
        ? 'awaitingResume'
        : 'awaitingCast'
      : control.outcome === 'unknown'
        ? undefined
        : !locked &&
            !refreshFailed &&
            !view.readonly &&
            !unfinished &&
            control.outcome === 'conflict'
          ? control.variables?.kind === 'resume'
            ? 'castEnded'
            : 'startChanged'
          : progress?.hint;
  const saveAction =
    progress?.action === 'takeOver' || progress?.action === 'resume'
      ? 'checkSaved'
      : progress?.action;
  const checkSaved = () => {
    if (control.outcome === 'failed') control.reset();
    void controller.readCurrent().catch(() => undefined);
  };
  const resume = () => {
    if (locked) return;
    const current = controller.snapshot();
    const next = castProgress(current.status, view.readonly).action;
    if (next === 'checkSaved') return checkSaved();
    if (next === 'retry') {
      void controller.retry().catch(() => undefined);
      return;
    }
    const cast = current.result?.cast;
    if (
      !refreshFailed &&
      cast &&
      cast.id === view.cast?.id &&
      (next === 'resume' || next === 'takeOver')
    ) {
      action.reset();
      collection.reset();
      playRequested.current = !document.hidden;
      control.mutate({ kind: 'resume', id: cast.id, input: controlInput(cast) });
    }
  };
  const failed =
    (state.status === 'saveFailed' ? state.error : null) ??
    (collection.outcome === 'failed' ? collection.error : null) ??
    (action.outcome === 'failed' ? action.error : null) ??
    (control.outcome === 'failed' ? control.error : null);
  const unknown = [action, control, collection].some((op) => op.outcome === 'unknown');
  const retryUnknown = () => {
    if (action.outcome === 'unknown' && action.variables) action.mutate(action.variables);
    else if (collection.outcome === 'unknown' && collection.variables)
      collection.mutate(collection.variables);
    else if (control.outcome === 'unknown' && control.variables) control.mutate(control.variables);
  };
  const refresh = () => void query.refetch();
  // Keep recovery reachable on the same side of the overlay as the player.
  // Resolving an old request and reading a fresh profile never start a cast.
  const notice = (): LakeBridge['notice'] => {
    if (state.status === 'unknown') return null;
    if (unknown)
      return {
        message: text('saveUnknown'),
        recovery: { label: text('retry'), run: retryUnknown },
      };
    if (refreshFailed) {
      if (query.isFetching) return { message: text('checking') };
      return {
        message: text('refreshFailed'),
        recovery: { label: text('refreshProgress'), run: refresh },
      };
    }
    if (control.isPending && hint) return { message: text(hint) };
    if (view.readonly && !unfinished) return { message: text('closed') };
    if (hint === 'startChanged' || hint === 'castEnded') return { message: text(hint) };
    if (control.outcome === 'failed') return { message: text('castRefused') };
    return null;
  };
  return (
    <div className="page lake-page">
      <PageHeader
        back={
          <Link className="game-back-link lake-back" to="/games">
            {text('back')}
          </Link>
        }
        title={text('title')}
        actions={
          <GameWallets
            wallets={{
              balance: unitsToNatural(view.wallet.general_milli, 'general'),
              gameBalance: unitsToNatural(view.wallet.game_milli, 'game'),
            }}
          />
        }
      />
      <Note tone="info">
        {view.readonly
          ? text('closed')
          : Object.values(view.settings.exchanges).some((direction) => direction.enabled)
            ? text('exchangeAvailable')
            : text('exchangeUnavailable')}
      </Note>
      <NativeLake
        bridge={{
          language,
          translate: nativeEnglish,
          profile: () => view.profile,
          revision: () => view.revision,
          snapshot: controller.snapshot,
          projection: controller.projection,
          held: (held) => controller.setHeld(held),
          tick: () => controller.tick(),
          act: onAction,
          claimCollection: async (location) => {
            if (blocked) return;
            action.reset();
            control.reset();
            return collection.mutateAsync(location);
          },
          start: () => {
            if (blocked) return;
            action.reset();
            collection.reset();
            playRequested.current = !document.hidden;
            control.mutate({ kind: 'start', expected_profile_revision: view.revision });
          },
          resume,
          pause,
          checkSaved,
          exit: () => void navigate('/games'),
          notice: notice(),
          blocked: () => blocked,
          busy: () =>
            locked ||
            (refreshFailed && (progress?.action === 'takeOver' || progress?.action === 'resume')),
          readonly: () => view.readonly,
          text,
        }}
      />
      {refreshFailed ? (
        <Note
          tone="warn"
          action={
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              disabled={query.isFetching}
              onClick={refresh}
            >
              {text('refreshProgress')}
            </button>
          }
        >
          {text('refreshFailed')}
        </Note>
      ) : null}
      <Card className="lake-platform-controls">
        {failed ? <ErrorState error={failed} /> : null}
        {!locked &&
        !refreshFailed &&
        (action.outcome === 'conflict' || collection.outcome === 'conflict') ? (
          <p role="status">{text('actionChanged')}</p>
        ) : null}
        <p className="lake-save-note">
          {text('saveHelp')} <span role="status">{hint ? text(hint) : null}</span>
        </p>
        {saveAction && (unfinished || saveAction === 'retry') ? (
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={locked}
            onClick={saveAction === 'pause' ? pause : saveAction === 'retry' ? resume : checkSaved}
          >
            {text(saveAction)}
          </button>
        ) : null}
        {unknown ? (
          <div role="status">
            <p>{text('saveUnknown')}</p>
            <button className="nb-btn nb-btn--secondary" type="button" onClick={retryUnknown}>
              {text('retry')}
            </button>
          </div>
        ) : null}
      </Card>
      <LakeExchange
        view={view}
        account={account}
        text={text}
        refreshing={refreshFailed || query.isFetching}
        fishing={state.status === 'running' || state.status === 'saving'}
        onRulesChanged={() => setExchangeRulesChanged(true)}
      />
    </div>
  );
}
export function LakeNotesPage() {
  const session = useUserSession(),
    account = session.data?.user.id;
  return (
    <UserPageGate>{account ? <LakeContent key={account} account={account} /> : null}</UserPageGate>
  );
}
