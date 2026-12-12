import {
  directions,
  directionUnits,
  naturalToUnits,
  unitsToNatural,
  type LakeSettings,
} from '@shared/lakenotes/api';

export function lakeDraft(value: LakeSettings): LakeSettings {
  return {
    ...value,
    exchanges: Object.fromEntries(
      directions.map((d) => {
        const v = value.exchanges[d],
          pair = directionUnits[d];
        return [
          d,
          {
            ...v,
            source_amount: v.source_amount ? unitsToNatural(v.source_amount, pair[0]) : '',
            target_amount: v.target_amount ? unitsToNatural(v.target_amount, pair[1]) : '',
            daily_source_limit: v.daily_source_limit
              ? unitsToNatural(v.daily_source_limit, pair[0])
              : '',
          },
        ];
      }),
    ) as LakeSettings['exchanges'],
  };
}
export function lakeWire(value: LakeSettings): LakeSettings {
  return {
    ...value,
    exchanges: Object.fromEntries(
      directions.map((d) => {
        const v = value.exchanges[d],
          pair = directionUnits[d];
        const daily_source_limit = v.daily_source_limit
          ? naturalToUnits(v.daily_source_limit, pair[0], true)
          : '';
        if (!v.enabled && !v.source_amount && !v.target_amount)
          return [d, { ...v, daily_source_limit }];
        return [
          d,
          {
            ...v,
            source_amount: naturalToUnits(v.source_amount, pair[0]),
            target_amount: naturalToUnits(v.target_amount, pair[1]),
            daily_source_limit,
          },
        ];
      }),
    ) as LakeSettings['exchanges'],
  };
}
