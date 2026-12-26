import { expect, it } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { LikesRoundLog } from './Log';
import { eventValue, likesView, roundFacts } from './normalize';
import { testCatalog } from './testCatalog';
import wire from './testdata/authority.json';

const source = wire.rounds[0];

for (const locale of ['en', 'zh'] as const) {
  for (const you of [0, 1] as const) {
    it(`shows whose plan was revealed and preserves explicit empty values in ${locale} for seat ${you}`, async () => {
      const facts = roundFacts(source.facts);
      facts.events[0] = eventValue({
        id: 1,
        round: 1,
        stage: 'reveal',
        kind: 'reveal',
        seat: null,
        data: {
          plans: [
            { purchases: [], main: null, extra: [] },
            {
              purchases: [{ item: 'api' }],
              main: { skillId: 'GEM22', pay: 'api' },
              extra: [{ skillId: 'GEM22' }],
            },
          ],
          trace: { enabled: false, attempt: 0, other: null, marks: [], meta: {} },
        },
      });
      const { container } = await renderWithProviders(
        <LikesRoundLog
          catalog={testCatalog.modes.quick}
          you={you}
          round={{
            round: 1,
            before: likesView(source.before),
            after: likesView(source.after),
            facts,
            startEvents: [],
            timeouts: [false, false],
          }}
        />,
        { station: 'user', role: 'user', locale },
      );
      const reveal = container.querySelector('.likes-event[data-kind="reveal"]')!;
      const plans = reveal.querySelectorAll('dd:first-of-type > p');
      const own = locale === 'zh' ? '你的方案' : 'Your plan';
      const other = locale === 'zh' ? '对手方案' : 'Opponent’s plan';
      expect(plans).toHaveLength(2);
      expect(plans[0]).toHaveTextContent(you === 0 ? own : other);
      expect(plans[1]).toHaveTextContent(you === 1 ? own : other);
      expect(plans[0]).toHaveTextContent(locale === 'zh' ? '购物: 无' : 'Purchase: None');
      expect(plans[0]).toHaveTextContent(locale === 'zh' ? '主技能: 跳过' : 'Main skill: Skip');
      expect(plans[0]).toHaveTextContent(locale === 'zh' ? '额外技能: 无' : 'Extra skill: None');
      expect(plans[1]).toHaveTextContent(locale === 'zh' ? 'API支付' : 'API payment');
      expect(plans[1]).not.toHaveTextContent(
        locale === 'zh' ? '主技能: 技能:' : 'Main skill: Skill:',
      );
      expect(plans[1]).not.toHaveTextContent(
        locale === 'zh' ? '支付方式: API支付' : 'Payment: API payment',
      );
      expect(plans[1]).not.toHaveTextContent(locale === 'zh' ? '自动支付' : 'Automatic payment');
      expect(reveal).toHaveTextContent(locale === 'zh' ? '否' : 'No');
      expect(reveal).toHaveTextContent('attempt: 0');
      expect(reveal).toHaveTextContent('other: —');
      expect(reveal).toHaveTextContent('marks: []');
      expect(reveal).toHaveTextContent('meta: {}');
      const field = Array.from(
        container.querySelectorAll('.likes-event[data-kind="cast"] dt'),
      ).find((el) => el.textContent === (locale === 'zh' ? '资源消耗' : 'Resource costs'));
      expect(field?.nextElementSibling).toHaveTextContent(locale === 'zh' ? '无' : 'None');
    });
  }
}
