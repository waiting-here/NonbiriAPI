import { CreditNumber } from '@shared/components/CreditNumber';
import { useGameCopy } from '../copy';
import { formatCredits } from './strict';

export function GameMoney({ value }: { readonly value: string }) {
  const { text } = useGameCopy();
  return (
    <span className="game-money">
      <CreditNumber value={formatCredits(value)} />{' '}
      <span className="game-money__unit">
        {text(/^-?1(?:\.0+)?$/.test(value) ? 'common.credit' : 'common.credits')}
      </span>
    </span>
  );
}
