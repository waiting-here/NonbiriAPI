import { groups } from './whaleConfig';

export const neighborTerms =
  '自动觅食 自动出门 自动蹭饭 自动串门 蹭饭优先级 蹭饭概率 先找邻居 下海 打野 邻居户数 搜索户数 forage foraging neighbors open homes first chance';

export const havenTerms = [
  '鲸鱼湾 小筑 小鲸币 喂养 装扮 服装 收益 金币 茶泡饭 大碗白米饭 海苔小饭团 whale-haven whale haven pearls social fees',
  ...Object.values(groups).flat(),
  neighborTerms,
].join(' ');

// The game name narrows the directory, not the fields in the editor.
export function fieldSearch(search: unknown) {
  return typeof search === 'string'
    ? search.replace(/鲸鱼湾小筑|鲸鱼湾|小筑|whale[- ]haven/gi, ' ').trim()
    : '';
}
