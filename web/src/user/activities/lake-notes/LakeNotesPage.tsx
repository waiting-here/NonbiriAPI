import { CreditText } from '@shared/components/CreditText';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { shouldRetry } from '@shared/query/client';
import { Link } from 'react-router';
import { Card, ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { Field } from '@shared/components/ui/Field';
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
}: {
  onRulesChanged?: () => void;
  view: ProfileView;
  account: string;
  text: LakeText;
}) {
  const client = useQueryClient(),
    formatTime = useDateTimeFormatter(),
    settings = view.settings;
  const enabled = directions.filter((d) => settings.exchanges[d].enabled);
  const [direction, setDirection] = useState<Direction>(enabled[0] ?? 'general_to_coins'),
    [quantity, setQuantity] = useState('1'),
    [quote, setQuote] = useState<Quote | null>(null),
    [allowance, setAllowance] = useState<Quote | null>(null),
    [error, setError] = useState<unknown>(null),
    [quoting, setQuoting] = useState(false),
    [saved, setSaved] = useState(false);
  const operation = useRetainedOperation(
    async (input: Parameters<typeof exchange>[0], key, context) => {
      const result = await exchange(input, key, { signal: context.signal });
      context.commit(() => {
        client.setQueryData(lakeKeys(account), result.profile);
        setSaved(true);
        setAllowance(result.receipt);
        setQuote(null);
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
          if (error) setQuote(null);
          await client.invalidateQueries({ queryKey: lakeKeys(account) });
        });
    },
    ['user', 'lake-notes'],
  );
  const unknown = operation.outcome === 'unknown',
    locked = operation.isPending || unknown;
  const actual = enabled.includes(direction) ? direction : enabled[0];
  const preview = async () => {
    if (!actual || locked || quoting) return;
    setQuote(null);
    setError(null);
    setSaved(false);
    setQuoting(true);
    try {
      if (!/^[1-9][0-9]{0,38}$/.test(quantity)) throw new Error(text('batchInvalid'));
      const result = await economySessionRequest(
        client,
        () => getQuote({ direction: actual, quantity }),
        account,
      );
      setQuote(result);
      setAllowance(result);
    } catch (e) {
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
    if (!quote || view.readonly) return;
    operation.mutate({
      direction: quote.direction,
      quantity: quote.quantity,
      expected_settings_revision: quote.settings_revision,
      expected_profile_revision: quote.profile_revision,
    });
  };
  if (operation.error instanceof LakeRulesChanged) return <RulesReload text={text} />;
  if (!enabled.length && !unknown && !saved) return null;
  const insufficientAllowance =
    quote?.daily_source_remaining != null &&
    BigInt(quote.source_amount) > BigInt(quote.daily_source_remaining);
  const pair = quote ? directionUnits[quote.direction] : null;
  const allowanceUnit = allowance ? directionUnits[allowance.direction][0] : null;
  const rate = actual ? settings.exchanges[actual] : null;
  const rateUnits = actual ? directionUnits[actual] : null;
  const funds = quote;
  const sourceBalance = rateUnits
    ? rateUnits[0] === 'coins'
      ? (funds?.coins ?? view.profile.coins)
      : (funds?.wallet ?? view.wallet)[rateUnits[0] === 'general' ? 'general_milli' : 'game_milli']
    : null;
  return (
    <Card>
      <h2>{text('exchangeHeading')}</h2>
      {rate && rateUnits ? (
        <p>
          <CreditText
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
        onChange={() => {
          operation.reset();
          setSaved(false);
          setError(null);
        }}
        onSubmit={(e) => {
          e.preventDefault();
          void preview();
        }}
      >
        <fieldset disabled={locked || view.readonly || quoting}>
          <Field label={text('direction')}>
            {(props) => (
              <select
                {...props}
                value={actual}
                onChange={(e) => {
                  setDirection(e.target.value as Direction);
                  setQuote(null);
                  setAllowance(null);
                }}
              >
                {enabled.map((d) => (
                  <option key={d} value={d}>
                    {text(d)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={text('batches')}>
            {(props) => (
              <input
                {...props}
                inputMode="numeric"
                pattern="[1-9][0-9]*"
                maxLength={39}
                value={quantity}
                onChange={(e) => {
                  setQuantity(e.target.value);
                  setQuote(null);
                }}
                required
              />
            )}
          </Field>
          <button type="submit" className="nb-btn nb-btn--secondary">
            {text('quote')}
          </button>
        </fieldset>
      </form>
      {quote && pair ? (
        <p className="lake-quote">
          <CreditText
            i18nKey="user.lakeNotes.quoteAmounts"
            amounts={{
              sourceAmount: formatCredits(unitsToNatural(quote.source_amount, pair[0])),
              targetAmount: formatCredits(unitsToNatural(quote.target_amount, pair[1])),
            }}
            values={{ sourceUnit: text(pair[0]), targetUnit: text(pair[1]) }}
          />
        </p>
      ) : null}
      {allowance && allowanceUnit && allowance.daily_source_remaining != null ? (
        <div className="lake-daily-allowance">
          <p>
            <CreditText
              i18nKey="user.lakeNotes.dailyRemaining"
              amounts={{
                amount: formatCredits(
                  unitsToNatural(allowance.daily_source_remaining, allowanceUnit),
                ),
              }}
              values={{ unit: text(allowanceUnit) }}
            />
          </p>
          <p>{text('dailyReset', { time: formatTime(allowance.daily_reset_at) })}</p>
          {insufficientAllowance ? <p role="status">{text('dailyLimitReached')}</p> : null}
        </div>
      ) : null}
      {error || operation.error ? <ErrorState error={error ?? operation.error} /> : null}
      {operation.outcome === 'conflict' ? <p role="status">{text('exchangeConflict')}</p> : null}
      {unknown ? <p role="status">{text('exchangeUnknown')}</p> : null}
      {saved ? <p role="status">{text('exchangeSaved')}</p> : null}
      <button
        type="button"
        className="nb-btn nb-btn--primary"
        onClick={confirm}
        disabled={
          operation.isPending || (!unknown && (!quote || view.readonly || insufficientAllowance))
        }
      >
        {unknown ? text('retry') : text('exchangeConfirm')}
      </button>
      {!quote && !unknown && !saved && !view.readonly ? (
        <p className="lake-exchange-hint">{text('previewFirst')}</p>
      ) : null}
    </Card>
  );
}

function LakeContent({ account }: { account: string }) {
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
        document.querySelector<HTMLElement>('.lake-original .track')?.focus();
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
  if (reload || query.isPending || query.error || !query.data)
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
  const blocked = view.readonly || unfinished || locked;
  const onAction = async (input: Action) => {
    if (blocked) return;
    collection.reset();
    control.reset();
    return action.mutateAsync({ ...input, expected_profile_revision: view.revision });
  };
  const progress = state.result ? castProgress(state.status, view.readonly) : null;
  const hint =
    !locked && !view.readonly && !unfinished && control.outcome === 'conflict'
      ? control.variables?.kind === 'resume'
        ? 'castEnded'
        : 'startChanged'
      : progress?.hint;
  const saveAction =
    progress?.action === 'takeOver' || progress?.action === 'resume'
      ? 'checkSaved'
      : progress?.action;
  const checkSaved = () => void controller.readCurrent().catch(() => undefined);
  const pause = () => void controller.pause().catch(() => undefined);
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
    if (cast && cast.id === view.cast?.id && (next === 'resume' || next === 'takeOver')) {
      action.reset();
      collection.reset();
      control.mutate({ kind: 'resume', id: cast.id, input: controlInput(cast) });
    }
  };
  const failed =
    (state.status === 'saveFailed' ? state.error : null) ??
    (collection.outcome === 'failed' ? collection.error : null) ??
    (action.outcome === 'failed' ? action.error : null) ??
    (control.outcome === 'failed' ? control.error : null);
  const unknown = [action, control, collection].some((op) => op.outcome === 'unknown');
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
            control.mutate({ kind: 'start', expected_profile_revision: view.revision });
          },
          resume,
          pause,
          blocked: () => blocked,
          busy: () => locked,
          readonly: () => view.readonly,
          text,
        }}
      />
      <Card className="lake-platform-controls">
        {failed ? <ErrorState error={failed} /> : null}
        {!locked && (action.outcome === 'conflict' || collection.outcome === 'conflict') ? (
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
            <button
              className="nb-btn nb-btn--secondary"
              type="button"
              onClick={() => {
                if (action.outcome === 'unknown' && action.variables)
                  action.mutate(action.variables);
                else if (collection.outcome === 'unknown' && collection.variables)
                  collection.mutate(collection.variables);
                else if (control.outcome === 'unknown' && control.variables)
                  control.mutate(control.variables);
              }}
            >
              {text('retry')}
            </button>
          </div>
        ) : null}
      </Card>
      <LakeExchange
        view={view}
        account={account}
        text={text}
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
