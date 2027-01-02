import { CreditNumber } from '@shared/components/CreditNumber';
import type { DuelText } from '../common/duel/copy';
import type { ReactNode } from 'react';
import { Trans } from 'react-i18next';
import type {
  BlackjackCard,
  BlackjackFact,
  BlackjackHand,
  BlackjackTable,
} from '@shared/games/blackjack';
import { duelCopyKeys, useDuelText } from '../common/duel/copy';
import { creditsFromMilli, formatCredits } from '../common/strict';
import { PublicGameIdentity } from '../common/PublicGameIdentity';

const reviewTerms = { term: <span className="game-review-term" /> };

const ranks = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const suits = ['♠', '♥', '♣', '♦'];

export function PlayingCard({
  card,
  identity,
  small = false,
}: {
  readonly card: BlackjackCard | null;
  readonly identity: string;
  readonly small?: boolean;
}) {
  const text = useDuelText();
  const name = card
    ? [
        text('blackjack.spades'),
        text('blackjack.hearts'),
        text('bidding.clubs'),
        text('bidding.diamonds'),
      ][card.suit]
    : text('blackjack.dealerHoleCard');
  const isCourt = !!card && (card.rank === 1 || card.rank >= 11);
  return (
    <span
      className={`bid-reward bj-card ${small ? 'bj-card--small' : ''} ${isCourt ? 'is-court' : ''} ${card ? (card.suit % 2 ? 'bid-reward--0' : '') : 'bj-card--back'}`}
      data-card-key={identity}
      aria-label={card ? `${ranks[card.rank]} ${name}` : name}
      role="img"
    >
      {card ? (
        <>
          <span className="bid-reward__corner" aria-hidden="true">
            {ranks[card.rank]}
            <small>{suits[card.suit]}</small>
          </span>
          <span className="bid-reward__suit" aria-hidden="true">
            {suits[card.suit]}
          </span>
          <strong aria-hidden="true">{ranks[card.rank]}</strong>
          <span className="bid-reward__corner bid-reward__corner--bottom" aria-hidden="true">
            {ranks[card.rank]}
            <small>{suits[card.suit]}</small>
          </span>
        </>
      ) : (
        <svg
          className="bj-card-crest"
          viewBox="0 0 36 48"
          width="26"
          height="34"
          aria-hidden="true"
        >
          <rect
            x="3"
            y="3"
            width="30"
            height="42"
            rx="4"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.45"
            strokeWidth="1.2"
          />
          <path
            d="M18 11 L23 21 L31 24 L23 27 L18 37 L13 27 L5 24 L13 21 Z"
            fill="currentColor"
            fillOpacity="0.22"
            stroke="currentColor"
            strokeWidth="1.2"
          />
          <circle cx="18" cy="24" r="2.6" fill="currentColor" />
        </svg>
      )}
    </span>
  );
}

export function HandCards({
  hand,
  identity,
  small = false,
  outcome,
}: {
  readonly hand: BlackjackHand;
  readonly identity: string;
  readonly small?: boolean;
  readonly outcome?: string;
}) {
  const text = useDuelText();
  const isBust = hand.total.value > 21;
  const statusKey = hand.natural ? 'natural' : isBust ? 'bust' : hand.stood ? 'stood' : 'deciding';
  const label = hand.natural
    ? text('blackjack.blackjack2')
    : isBust
      ? text('blackjack.bust')
      : hand.stood
        ? text('blackjack.stood')
        : text('blackjack.deciding');
  return (
    <div
      className={`bj-hand ${isBust ? 'is-bust' : ''} ${hand.natural ? 'is-natural' : ''} ${hand.stood && !isBust && !hand.natural ? 'is-stood' : ''} ${outcome ? `is-outcome-${outcome}` : ''}`}
      data-status={statusKey}
    >
      <div className="bj-cards">
        {hand.cards.map((card, i) => (
          <PlayingCard
            key={`${identity}:${i}`}
            card={card}
            identity={`${identity}:${i}:${card.rank}:${card.suit}`}
            small={small}
          />
        ))}
      </div>
      <p className="bj-hand-score">
        <strong data-score-key={`${identity}:${hand.total.value}:${hand.stood}`}>
          {hand.total.value}
          {hand.total.soft && <small>{text('blackjack.soft')}</small>}
        </strong>
        <span className={`bj-status-pill bj-status-pill--${outcome ?? statusKey}`}>
          {outcome ? outcomeText(outcome, text) : label}
        </span>
        {hand.units === 2 && <b className="bj-double-chip">×2</b>}
        {hand.split && <span className="bj-split-pill">{text('blackjack.split')}</span>}
      </p>
    </div>
  );
}

export function BlackjackBoard({
  table,
  ownSeat,
  controls,
}: {
  readonly table: BlackjackTable;
  readonly ownSeat: number | null;
  readonly controls?: ReactNode;
}) {
  const text = useDuelText();
  const cards = table.fact.cards;
  const mine = cards?.seats.find((seat) => seat.number === ownSeat);
  const myTerms = table.fact.seats.find((seat) => seat.seat === ownSeat);
  const hasOwnArea = ownSeat !== null && table.phase !== 'seating';
  const dealerBust = !!cards && !cards.hole_hidden && cards.dealer_total.value > 21;
  const dealerNatural =
    !!cards && !cards.hole_hidden && cards.dealer.length === 2 && cards.dealer_total.value === 21;
  const handOutcome = (seatNo: number, handIndex: number) =>
    table.phase === 'result'
      ? table.fact.settlements.find((s) => s.seat === seatNo)?.hands[handIndex]?.outcome
      : undefined;
  const identityFor = (seat: number) => {
    const value = table.realtime_identities?.find((identity) => identity.seat === seat);
    return value
      ? { kind: 'public' as const, displayName: value.display_name, avatarURL: value.avatar_url }
      : { kind: 'anonymous' as const };
  };
  return (
    <section
      className={`bj-board bj-board--viewer-${ownSeat === null ? 'spectator' : 'participant'} bj-board--phase-${table.phase}`}
      aria-label={text('blackjack.blackjackTable')}
    >
      <div className="bj-table-watermark" aria-hidden="true">
        BLACKJACK <span>3 : 2</span>
      </div>
      <section
        className={`bj-dealer ${dealerBust ? 'is-bust' : ''} ${dealerNatural ? 'is-natural' : ''}`}
        aria-label={text('blackjack.dealer')}
      >
        <h2>
          {text('blackjack.dealer')} <small>{text('blackjack.standsOnSoft17')}</small>
        </h2>
        <div className="bj-cards">
          {cards ? (
            <>
              {cards.dealer.map((card, i) => (
                <PlayingCard
                  key={`${table.id}:dealer:${i}`}
                  identity={`${table.id}:dealer:${i}:${card.rank}:${card.suit}`}
                  card={card}
                />
              ))}
              {cards.hole_hidden && <PlayingCard identity={`${table.id}:hole`} card={null} />}
            </>
          ) : (
            <>
              <PlayingCard identity="waiting-dealer-0" card={null} />
              <PlayingCard identity="waiting-dealer-1" card={null} />
            </>
          )}
        </div>
        <p className="bj-dealer-total">
          {cards?.hole_hidden ? (
            <span className="bj-dealer-pill is-hidden">
              {text('blackjack.holeCardOpensWhenEveryoneFinishes')}
            </span>
          ) : cards ? (
            <strong
              className={`bj-dealer-pill ${dealerBust ? 'is-bust' : dealerNatural ? 'is-natural' : ''}`}
              data-score-key={`dealer:${cards.dealer_total.value}`}
            >
              {cards.dealer_total.value} {text('blackjack.points')}
              {dealerBust ? ` · ${text('blackjack.bust')}` : ''}
            </strong>
          ) : (
            <span className="bj-dealer-pill">{text('blackjack.waitingToDeal')}</span>
          )}
        </p>
      </section>
      {hasOwnArea && (
        <section className="bj-mine" aria-label={text('blackjack.yourHands')}>
          <h2>
            {text('blackjack.yourHands')} <small>#{ownSeat + 1}</small>
          </h2>
          <PublicGameIdentity
            identity={identityFor(ownSeat)}
            anonymousLabel={text('blackjack.anonymousCardPlayer')}
            isMe
            meLabel={text('bidding.you')}
          />
          {myTerms?.emote && (
            <span className="bj-emote" role="status">
              {emoteText(myTerms.emote, text)}
            </span>
          )}
          <div className="bj-hands">
            {mine?.hands.map((hand, i) => (
              <section key={i}>
                <h3>
                  {mine.hands.length > 1
                    ? `${text('blackjack.hand')} ${i + 1}`
                    : text('blackjack.yourHand')}
                </h3>
                <HandCards
                  hand={hand}
                  identity={`${table.id}:seat:${mine.number}:hand:${i}`}
                  outcome={handOutcome(mine.number, i)}
                />
              </section>
            ))}
          </div>
        </section>
      )}
      {controls}
      <div
        className={`bj-seats ${hasOwnArea ? 'bj-seats--eight' : 'bj-seats--nine'}`}
        aria-label={text('blackjack.otherSeats')}
      >
        {Array.from({ length: 9 }, (_, number) => {
          if (number === ownSeat && hasOwnArea) return null;
          const terms = table.fact.seats.find((s) => s.seat === number),
            seat = cards?.seats.find((s) => s.number === number);
          return (
            <section
              key={number}
              className={`bj-seat ${terms ? 'is-occupied' : ''} ${number === ownSeat ? 'is-own' : ''}`}
              aria-label={`${text('blackjack.seat')} ${number + 1}`}
            >
              <header>
                <strong>
                  #{number + 1}
                  {number === ownSeat && ` · ${text('bidding.you')}`}
                </strong>
                <span className={terms ? 'bj-seat-stake' : 'bj-seat-open'}>
                  {terms ? (
                    <CreditNumber wrapThousands value={formatCredits(terms.stake)} />
                  ) : (
                    text('blackjack.open')
                  )}
                </span>
              </header>
              {terms && (
                <PublicGameIdentity
                  identity={identityFor(number)}
                  anonymousLabel={text('blackjack.anonymousCardPlayer')}
                  isMe={number === ownSeat}
                  meLabel={text('bidding.you')}
                  size={24}
                />
              )}
              {seat ? (
                seat.hands.map((hand, i) => (
                  <HandCards
                    key={i}
                    hand={hand}
                    identity={`${table.id}:seat:${number}:hand:${i}`}
                    small
                    outcome={handOutcome(number, i)}
                  />
                ))
              ) : terms ? (
                <p className="bj-seat-waiting">{text('blackjack.seated')}</p>
              ) : (
                <span className="bj-empty-seat" aria-hidden="true">
                  ♧
                </span>
              )}
              {terms?.stopped && (
                <small className="bj-seat-autostand">{text('blackjack.autoStand')}</small>
              )}
              {terms?.emote && (
                <span className="bj-emote" role="status">
                  {emoteText(terms.emote, text)}
                </span>
              )}
            </section>
          );
        })}
      </div>
    </section>
  );
}

export function emoteText(emote: string, text: DuelText) {
  return (
    (
      {
        hello: text('blackjack.hello'),
        nice: text('blackjack.nice'),
        wow: text('blackjack.wow'),
        good_luck: text('blackjack.goodLuck'),
        thanks: text('blackjack.thanks'),
        gg: text('blackjack.gG'),
      } as Record<string, string>
    )[emote] ?? ''
  );
}

export function outcomeText(outcome: string, text: DuelText) {
  return (
    (
      {
        win: text('blackjack.win'),
        loss: text('blackjack.loss'),
        push: text('blackjack.push'),
        natural: text('blackjack.blackjack2'),
      } as Record<string, string>
    )[outcome] ?? ''
  );
}

const milli = (value: string) => formatCredits(creditsFromMilli(BigInt(value)));

export function BlackjackSettlement({
  fact,
  seat,
}: {
  readonly fact: BlackjackFact;
  readonly seat: number | null;
}) {
  const text = useDuelText();
  const settlements =
    seat === null ? fact.settlements : fact.settlements.filter((s) => s.seat === seat);
  return (
    <section
      className="bj-settlement"
      aria-label={text('blackjack.settlementDetails')}
      data-settlement
    >
      <h2>{seat === null ? text('blackjack.tableResults') : text('blackjack.yourResults')}</h2>
      {settlements.map((s) => (
        <div key={s.seat} className="bj-settled-seat">
          {seat === null && (
            <h3>
              {text('blackjack.seat')} #{s.seat + 1}
            </h3>
          )}
          {s.hands.map((h, i) => (
            <article key={i} className={`bj-payout bj-payout--${h.outcome}`}>
              <header>
                <span>
                  {text('blackjack.hand')} {i + 1}
                </span>
                <strong className={`bj-payout-badge bj-payout-badge--${h.outcome}`}>
                  {outcomeText(h.outcome, text)}
                </strong>
              </header>
              <dl>
                <div>
                  <dt>{text('blackjack.stake')}</dt>
                  <dd>
                    <CreditNumber wrapThousands value={milli(h.stake_milli)} />
                  </dd>
                </div>
                <div>
                  <dt>{text('blackjack.grossReturn')}</dt>
                  <dd>
                    <CreditNumber wrapThousands value={milli(h.gross_milli)} />
                  </dd>
                </div>
                <div>
                  <dt>{text('blackjack.platformFee')}</dt>
                  <dd>
                    −<CreditNumber wrapThousands value={milli(h.platform_milli)} />
                  </dd>
                </div>
                <div>
                  <dt>{text('blackjack.welfarePool')}</dt>
                  <dd>
                    −<CreditNumber wrapThousands value={milli(h.welfare_milli)} />
                  </dd>
                </div>
                <div>
                  <dt>{text('blackjack.thursdayPool')}</dt>
                  <dd>
                    −<CreditNumber wrapThousands value={milli(h.thursday_milli)} />
                  </dd>
                </div>
                <div className="bj-net">
                  <dt>
                    <Trans
                      i18nKey={duelCopyKeys['blackjack.generalCreditsPaid']}
                      components={reviewTerms}
                    />
                  </dt>
                  <dd data-payout={h.net_milli}>
                    <CreditNumber wrapThousands value={milli(h.net_milli)} />
                  </dd>
                </div>
                <div>
                  <dt>
                    <Trans i18nKey={duelCopyKeys['blackjack.handDelta']} components={reviewTerms} />
                  </dt>
                  <dd>
                    <CreditNumber
                      wrapThousands
                      value={milli(String(BigInt(h.net_milli) - BigInt(h.stake_milli)))}
                    />
                  </dd>
                </div>
              </dl>
            </article>
          ))}
        </div>
      ))}
      <p>
        <Trans
          i18nKey={duelCopyKeys['blackjack.allNormalReturnsAreGeneralCreditsIncluding']}
          components={reviewTerms}
        />
      </p>
    </section>
  );
}
