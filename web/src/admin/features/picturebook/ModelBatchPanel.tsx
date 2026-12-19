import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorState } from '@shared/components/States';
import { Button, FormActions } from '@shared/components/ui';
import { usePictureBookText, type PictureBookText } from '@shared/picturebook/copy';
import type { AdminModel } from './adminApi';
import type { BatchReport, ModelChoice } from './useCatalogDrafts';

type Issue = BatchReport['issues'][number];

function issueText(issue: Issue, t: PictureBookText) {
  switch (issue.code) {
    case 'revision_conflict':
      return t(
        '这项已在别处修改。先核对原稿，再读回新版本。',
        'This model changed elsewhere. Review your draft before reloading.',
      );
    case 'stale_catalog':
      return t('目录已更新，请重新读取这个模型。', 'The catalog changed. Reload this model.');
    case 'invalid_price':
      return t('请检查该模型的价格。', 'Check the prices for this model.');
    case 'capacity':
      return t('已达到可配置模型数量上限。', 'The configured model limit has been reached.');
    case 'capability_unconfirmed':
    case 'invalid_size':
    case 'invalid_type':
    case 'missing_mapping':
      return t(
        '目录中的参数或尺寸暂不可用，请检查模型信息。',
        'Review the model information. A parameter or size is unavailable.',
      );
    default:
      return issue.safe_message;
  }
}

export function ModelBatchPanel({
  choices,
  pending,
  uncertain,
  locked,
  canWrite,
  error,
  result,
  onView,
  onSelect,
  onReload,
  onSubmit,
}: {
  choices: ModelChoice[];
  pending: boolean;
  uncertain: boolean;
  locked: boolean;
  canWrite: boolean;
  error: unknown;
  result: BatchReport | null;
  onView: (model: AdminModel) => void;
  onSelect: (model: AdminModel, select: boolean) => void;
  onReload: (id: string) => void;
  onSubmit: () => void;
}) {
  const t = usePictureBookText();
  const { t: copy } = useTranslation();
  const checked = choices.filter((row) => row.selected);
  const count = checked.length;
  const target = useRef<HTMLLIElement>(null);
  const disabling = checked.some((row) => row.model.enabled && row.draft?.enabled === false);
  const unresolved = checked.some((row) => !row.draft);
  const issues = result?.issues ?? [];
  const problem = checked.find(
    (row) => !row.draft || issues.some((issue) => issue.model_id === row.model.id),
  );
  const other = issues.filter((issue) => !choices.some((row) => row.model.id === issue.model_id));
  const committed = result?.applied;
  return (
    <section className="picturebook-stack">
      {uncertain && (
        <p role="status">
          {t(
            '还没收到这批模型的保存结果。重试会用原来的选择和内容。',
            'Save not confirmed. Retry with the same models and settings.',
          )}
        </p>
      )}
      {error ? <ErrorState error={error} /> : null}
      {result &&
        (committed ? (
          <p role="status">
            {t(
              '已一起保存 ' + result.receipts.length + ' 个模型。',
              'Saved ' +
                result.receipts.length +
                (result.receipts.length === 1 ? ' model.' : ' models together.'),
            )}
          </p>
        ) : (
          <div role="alert">
            <p>
              {t(
                '本批没有写入任何改动。草稿仍保留在此页。',
                'No changes were saved in this batch. Your drafts are still on this page.',
              )}
            </p>
            {other.map((issue, i) => (
              <p key={i}>{issueText(issue, t)}</p>
            ))}
          </div>
        ))}
      {choices.length ? (
        <>
          <h3>
            {t('已选模型', 'Selected models')} ({count}/50)
          </h3>
          {count === 50 && (
            <p role="status">
              {t(
                '一次最多保存 50 个模型。可先保存本批，或移出部分模型。',
                'Each batch holds 50 models. Save this batch or remove a model first.',
              )}
            </p>
          )}
          {choices.length > count && (
            <p>
              {t(
                '未选中的草稿留在本页，不会随这次批量保存提交。',
                'Unchecked drafts stay on this page and are excluded from this save.',
              )}
            </p>
          )}
          <ul className="picturebook-batch-list">
            {choices.map(({ model, draft, selected, dirty }) => {
              const name = model.upstream_model_id;
              const problems = issues.filter((issue) => issue.model_id === model.id);
              const stale = problems.some((issue) =>
                ['revision_conflict', 'stale_catalog'].includes(issue.code),
              );
              return (
                <li
                  className="picturebook-catalog-row"
                  key={model.id}
                  tabIndex={-1}
                  ref={problem?.model.id === model.id ? target : undefined}
                >
                  <div className="picturebook-batch-item">
                    <strong>{name}</strong>
                    <span>
                      {selected
                        ? dirty
                          ? t('有改动', 'Edited')
                          : t('已选', 'Selected')
                        : t('草稿未选中', 'Draft not selected')}
                    </span>
                    {draft ? (
                      <span>
                        {model.enabled && !draft.enabled
                          ? t('将下架', 'Will disable')
                          : !model.enabled && draft.enabled
                            ? t('将开放', 'Will enable')
                            : draft.enabled
                              ? t('开放', 'Enabled')
                              : t('关闭', 'Disabled')}{' '}
                        · {t('默认价', 'Base price')} {draft.price.paper} {t('草稿纸', 'paper')} +{' '}
                        {draft.price.brush} {t('画笔', 'brushes')}
                      </span>
                    ) : (
                      <strong className="nb-field__error">
                        {t('请先补全价格', 'Review the prices first')}
                      </strong>
                    )}
                    {problems.map((issue, i) => (
                      <span key={i} className="nb-field__error">
                        {issueText(issue, t)}
                      </span>
                    ))}
                  </div>
                  <div className="picturebook-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={t('编辑 ' + name, 'Edit ' + name)}
                      disabled={locked}
                      onClick={() => onView(model)}
                    >
                      {t('编辑', 'Edit')}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={
                        selected
                          ? t('移出批量 ' + name, 'Remove from batch ' + name)
                          : t('加入批量 ' + name, 'Add to batch ' + name)
                      }
                      disabled={locked || (!selected && count >= 50)}
                      onClick={() => onSelect(model, !selected)}
                    >
                      {selected ? t('移出批量', 'Remove') : t('加入批量', 'Add to batch')}
                    </Button>
                    {stale && (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={locked}
                        onClick={() => onReload(model.id)}
                      >
                        {dirty
                          ? t('放弃这一项草稿并重读', 'Discard this draft and reload')
                          : t('重新读取此项', 'Reload this model')}
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {count > 0 && unresolved && (
            <p role="status">
              {t(
                '有模型的价格还不完整。请编辑标出的模型，或把它移出本批。',
                'Finish the highlighted prices or remove those models from this batch.',
              )}
            </p>
          )}
          {problem && count > 3 ? (
            <Button variant="secondary" size="sm" onClick={() => target.current?.focus()}>
              {t('查看第一项问题', 'Show the first issue')}
            </Button>
          ) : null}
          {disabling && !uncertain && (
            <p role="status">
              {t(
                '下架会取消尚未开始的绘图并退款。进行中的绘图继续结算。',
                'Disabling a model cancels and refunds queued tasks. Running tasks continue.',
              )}
            </p>
          )}
          {count > 0 && (
            <FormActions>
              <Button
                variant="primary"
                disabled={pending || !canWrite || (!uncertain && unresolved)}
                onClick={onSubmit}
              >
                {uncertain
                  ? t('重试同一次批量保存', 'Retry the same batch save')
                  : copy('admin.picturebook.saveSelectedModels')}
              </Button>
            </FormActions>
          )}
        </>
      ) : null}
    </section>
  );
}
