import { Amount } from '@shared/components/Amount';
import { useWhaleText } from '../copy';
import type { GameSnapshot } from '../game/types';

function availablePayment(balance: string | number, remaining: bigint) {
  const amount = BigInt(balance);
  if (amount < 0n) return 0n;
  return amount < remaining ? amount : remaining;
}

export function FoodPayment({
  wallet,
  unitPrice,
  quantity,
}: {
  wallet: GameSnapshot['wallet'];
  unitPrice: number;
  quantity: number;
}) {
  const t = useWhaleText();
  const total = BigInt(unitPrice) * BigInt(quantity);
  const game = availablePayment(wallet.gameMilli, total);
  const general = availablePayment(wallet.generalMilli, total - game);
  const shortfall = total - game - general;
  const credits = t('积分', 'credits');
  return (
    <div className="nb-stack nb-stack--sm wh-food-payment">
      <strong>
        {t('合计', 'Total')} <Amount wrapThousands value={total} unit={credits} />
      </strong>
      <span>
        {t('游戏积分优先', 'Game credits first')}
        {' · '}
        <Amount wrapThousands value={game} unit={t('游戏积分', 'game credits')} /> +{' '}
        <Amount wrapThousands value={general} unit={t('通用积分', 'general credits')} />
      </span>
      {shortfall > 0n && (
        <span>
          {t('还差', 'Short by')} <Amount wrapThousands value={shortfall} unit={credits} />
        </span>
      )}
    </div>
  );
}
