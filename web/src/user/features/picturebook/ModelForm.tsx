import {
  Button,
  Field,
  Fields as FormFields,
  FormActions,
  WrappingSelect,
} from '@shared/components/ui';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { ResourceCost } from './ResourceCost';
import { useLayoutEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Card, EmptyState, ErrorState } from '@shared/components/States';
import { parameterLabel, usePictureBookText } from '@shared/picturebook/copy';
import {
  imageCount,
  initialValues,
  retainModelValues,
  prepareSubmission,
  previewPrice,
  previewUnitPrice,
  type ParameterValues,
} from '@shared/picturebook/parameters';
import { focusInvalidField } from '@shared/picturebook/focusInvalidField';
import { ModelParameterFields } from '@shared/picturebook/ModelParameterFields';
import { quoteTask, submitTask } from '@shared/picturebook/publicApi';
import { type ImageModel, type ImageTask, type SubmitInput } from '@shared/picturebook/publicTypes';
import { useImageOperation } from '@shared/picturebook/useImageOperation';
import type { ActivityWallet } from '@shared/limitedactivities/api';
import { economySessionRequest } from '../economy/queries';
import { useImageReconcile, pictureBookKeys } from './queries';

type QuoteCheck =
  | { status: 'checking'; controller: AbortController }
  | { status: 'stopped' }
  | { status: 'changed'; result: Awaited<ReturnType<typeof quoteTask>> }
  | { status: 'failed'; error: unknown };

function Fields({
  model,
  locked,
  permitted,
  wallet,
  uncertain,
  pending,
  submit,
  quote,
  onRefresh,
  initialDraft,
  onDraftChange,
  error,
}: {
  readonly model: ImageModel;
  readonly locked: boolean;
  readonly permitted: boolean;
  readonly wallet?: ActivityWallet;
  readonly uncertain: boolean;
  readonly pending: boolean;
  readonly submit: (input?: SubmitInput) => void;
  readonly quote: typeof quoteTask;
  readonly onRefresh: () => void;
  readonly initialDraft?: ParameterValues;
  readonly onDraftChange: (values: ParameterValues) => void;
  readonly error: unknown;
}) {
  const t = usePictureBookText();
  const [values, setValues] = useState<ParameterValues>(() => initialDraft ?? initialValues(model)),
    [attempted, setAttempted] = useState(false);
  const [check, setCheck] = useState<QuoteCheck>();
  const active = check?.status === 'checking' ? check.controller : undefined;
  // Each price check belongs to one confirmation. Undoing a later edit does
  // not restore it, and a late response cannot change the next draft.
  useLayoutEffect(() => () => active?.abort(), [active]);
  const updateValues = (patch: ParameterValues) => {
    const next = { ...values, ...patch };
    setValues(next);
    onDraftChange(next);
    active?.abort();
    setCheck(active || check?.status === 'stopped' ? { status: 'stopped' } : undefined);
  };
  const prepared = prepareSubmission(model, values);
  const quotePreview = previewPrice(model, values);
  const displayedPrice = quotePreview ?? previewUnitPrice(model, values);
  const total = quotePreview?.total;
  const enough =
    wallet &&
    total &&
    BigInt(wallet.sketch_paper) >= BigInt(total.paper) &&
    BigInt(wallet.sketch_brush) >= BigInt(total.brush);
  const problem = 'problem' in prepared ? prepared.problem : undefined;
  const canReserve = permitted && !!enough && !locked;
  if (active && !canReserve) setCheck(undefined);
  async function confirmOrder() {
    setAttempted(true);
    if (pending || active) return;
    if (uncertain) {
      submit();
      return;
    }
    if (!canReserve || !('input' in prepared)) return;
    const controller = new AbortController();
    setCheck({ status: 'checking', controller });
    let current: Awaited<ReturnType<typeof quoteTask>>;
    try {
      current = await quote(prepared.input, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setCheck({ status: 'failed', error });
      return;
    }
    if (controller.signal.aborted) return;
    if (
      current.model_revision !== model.revision ||
      current.pricing_revision !== model.pricing_revision ||
      current.total.paper !== prepared.price.paper ||
      current.total.brush !== prepared.price.brush ||
      current.unit.paper !== prepared.unit.paper ||
      current.unit.brush !== prepared.unit.brush
    ) {
      setCheck({ status: 'changed', result: current });
      onRefresh();
      return;
    }
    setCheck(undefined);
    submit(prepared.input);
  }
  return (
    <form
      className="picturebook-form"
      onInvalid={(event) => {
        focusInvalidField(event.currentTarget);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!uncertain && focusInvalidField(event.currentTarget)) return;
        void confirmOrder();
      }}
    >
      <fieldset disabled={locked}>
        <ModelParameterFields model={model} values={values} onChange={updateValues} />
      </fieldset>
      {wallet && total && !enough ? (
        <p role="status">
          {t(
            '活动币余额不足，请先兑换。',
            'Your activity balance is insufficient. Exchange credits first.',
          )}
        </p>
      ) : null}
      {active ? (
        <p role="status">
          {t(
            '正在核价，还没提交。修改参数或切换模型会取消本次核价。',
            'Checking the price. Editing the draft or switching models cancels this check before anything is queued.',
          )}
        </p>
      ) : check?.status === 'stopped' ? (
        <p role="status">
          {t(
            '已停止核价，任务没有提交。请核对后再确认。',
            'Price check canceled. Nothing was queued. Review the draft and confirm again.',
          )}
        </p>
      ) : null}
      {check?.status === 'changed' ? (
        <p role="status">
          {t('模型或价格已变化。当前整单价格：', 'The model or price changed. Current total: ')}
          <ResourceCost value={check.result.total} />
          {t('。请载入最新配置后再确认。', '. Load the latest configuration before confirming.')}
        </p>
      ) : null}
      {attempted && problem ? (
        <p role="alert">
          {problem === 'combination'
            ? t(
                '这些参数不能组合使用，请调整后再提交。',
                'This parameter combination is not supported.',
              )
            : problem === 'prompt_size'
              ? t('提示词或请求超过长度限制。', 'The prompt or request exceeds the length limit.')
              : problem === 'price'
                ? t(
                    '当前尺寸无可用价格，或总价超出限制。',
                    'This size has no price, or the total exceeds its limit.',
                  )
                : t('请检查参数：', 'Check parameter: ') + parameterLabel(problem, t)}
        </p>
      ) : null}
      {uncertain ? (
        <p role="status">
          {t(
            '还没收到提交结果。请重试，系统会用原来的内容和价格核对这一单，不会重复扣画材。',
            'No confirmation yet. Retry this order with the same content and price. You won’t spend supplies twice.',
          )}
        </p>
      ) : null}
      {check?.status === 'failed' ? (
        <>
          <p>
            {t(
              '核价失败，未提交任务。可以再次确认。',
              'The price check failed. Nothing was queued. You can confirm again.',
            )}
          </p>
          <ErrorState error={check.error} />
        </>
      ) : null}
      {error ? <ErrorState error={error} /> : null}
      <div className="picturebook-checkout">
        <dl className="picturebook-facts">
          <dt>{t('每张价格', 'Price per image')}</dt>
          <dd>
            {displayedPrice ? (
              <ResourceCost value={displayedPrice.unit} />
            ) : (
              t('此尺寸暂无可用价格', 'No price is available for this size')
            )}
          </dd>
          {displayedPrice ? (
            <>
              <dt>{t('计价依据', 'Price basis')}</dt>
              <dd>
                {displayedPrice.basis === 'size'
                  ? t('精确尺寸', 'Exact size')
                  : displayedPrice.basis === 'tier'
                    ? t('尺寸档位', 'Size tier')
                    : displayedPrice.basis === 'auto'
                      ? t('自动尺寸', 'Automatic size')
                      : t('默认价格', 'Default price')}
              </dd>
            </>
          ) : null}
          <dt>{t('本次预扣', 'Reservation')}</dt>
          <dd>
            <output>
              {total ? (
                <ResourceCost value={total} />
              ) : imageCount(model, values) === null ? (
                t('请先检查生成张数。', 'Check the image count first.')
              ) : displayedPrice ? (
                t('总价超出限制，请减少张数。', 'The total is too high. Choose fewer images.')
              ) : (
                '—'
              )}
            </output>
          </dd>
        </dl>
        <FormActions>
          <button
            className="nb-btn nb-btn--primary"
            type="submit"
            disabled={pending || !!active || (!uncertain && !canReserve)}
          >
            {uncertain
              ? t('重试同一次提交', 'Retry the same submission')
              : active
                ? t('正在核价', 'Checking price')
                : pending
                  ? t('正在提交', 'Submitting')
                  : t('确认预扣并加入队列', 'Reserve currency and join queue')}
          </button>
          {active && (
            <Button
              type="button"
              onClick={() => {
                active.abort();
                setCheck({ status: 'stopped' });
              }}
            >
              {t('取消核价', 'Cancel price check')}
            </Button>
          )}
        </FormActions>
      </div>
    </form>
  );
}
export function ModelForm({
  account,
  models,
  available,
  wallet,
  onAccepted,
}: {
  readonly account: string;
  readonly models: ImageModel[];
  readonly available: boolean;
  readonly wallet?: ActivityWallet;
  readonly onAccepted: (task: ImageTask) => void;
}) {
  const t = usePictureBookText(),
    reconcile = useImageReconcile(account),
    client = useQueryClient();
  const [snapshot, setSnapshot] = useState<ImageModel | undefined>(models[0]),
    [formGeneration, setFormGeneration] = useState(0),
    [drafts, setDrafts] = useState<Record<string, ParameterValues>>({});
  const operation = useImageOperation('steward', submitTask, reconcile);
  // A refresh can remove the last model after the order was sent. Keep its
  // original retry until the outcome is known, even with an empty catalog.
  if (!snapshot && models[0]) setSnapshot(models[0]);
  if (!models.length && !operation.locked)
    return (
      <Card>
        <h2>{t('创作图片', 'Create images')}</h2>
        <EmptyState
          title={t('暂无已开放的图像模型。', 'No image models have been made available.')}
          body={t(
            '管理员开放图像模型后即可在此提交创作任务。',
            'Image creation will open here once an administrator enables a model.',
          )}
        />
        {operation.error ? <ErrorState error={operation.error} /> : null}
      </Card>
    );
  const latest = models.find((model) => model.id === snapshot?.id);
  const stale =
    !latest ||
    latest.revision !== snapshot?.revision ||
    latest.pricing_revision !== snapshot?.pricing_revision;
  return (
    <Card>
      <DraftLeaveGuard dirty={operation.locked} />
      <h2>{t('创作图片', 'Create images')}</h2>
      <FormFields>
        <Field size="long" label={t('图像模型', 'Image model')}>
          {(props) => (
            <WrappingSelect
              {...props}
              disabled={operation.locked}
              value={snapshot?.id ?? ''}
              onChange={(event) => {
                const next = models.find((model) => model.id === event.target.value);
                if (next && snapshot && !drafts[next.id]) {
                  const previous = drafts[snapshot.id] ?? initialValues(snapshot);
                  setDrafts((old) => ({ ...old, [next.id]: retainModelValues(next, previous) }));
                }
                setSnapshot(next);
              }}
              options={[
                ...(!snapshot || !latest
                  ? [
                      {
                        value: snapshot?.id ?? '',
                        label:
                          snapshot?.display_name ??
                          t('请选择可用模型', 'Select an available model'),
                      },
                    ]
                  : []),
                ...models.map((model) => ({ value: model.id, label: model.display_name })),
              ]}
            />
          )}
        </Field>
      </FormFields>
      {snapshot ? (
        <>
          <p className="picturebook-prewrap">{snapshot.description}</p>
          {stale && !operation.locked ? (
            <div role="status">
              <p>
                {latest
                  ? t(
                      '模型配置已变化，请载入最新配置后再提交。',
                      'The model configuration changed. Load the latest configuration before submitting.',
                    )
                  : t(
                      '当前列表里已找不到这个模型，请改选可用模型。',
                      'This model is no longer in the list. Choose an available model.',
                    )}
              </p>
              {latest ? (
                <button
                  className="nb-btn nb-btn--secondary"
                  disabled={operation.locked}
                  onClick={() => setSnapshot(latest)}
                >
                  {t('载入最新配置', 'Load latest configuration')}
                </button>
              ) : null}
            </div>
          ) : null}
          {!available && !operation.locked ? (
            <p role="status">
              {t(
                '当前不能提交新任务。已受理任务仍可在下方查看。',
                'New submissions are unavailable. You can still view accepted tasks below.',
              )}
            </p>
          ) : null}
          <Fields
            key={
              snapshot.id +
              ':' +
              snapshot.revision +
              ':' +
              snapshot.pricing_revision +
              ':' +
              formGeneration
            }
            model={snapshot}
            locked={operation.locked}
            permitted={available && !stale}
            wallet={wallet}
            uncertain={operation.uncertain}
            pending={operation.pending}
            error={operation.error}
            initialDraft={drafts[snapshot.id]}
            onDraftChange={(values) => setDrafts((old) => ({ ...old, [snapshot.id]: values }))}
            quote={(input, signal) =>
              economySessionRequest(client, () => quoteTask(input, signal), account)
            }
            onRefresh={() =>
              void client.invalidateQueries({ queryKey: pictureBookKeys.models(account) })
            }
            submit={(input) => {
              const request = operation.input ?? input;
              if (request)
                void operation.run(request, (task) => {
                  onAccepted(task);
                  setDrafts((old) => ({ ...old, [snapshot.id]: initialValues(snapshot) }));
                  setFormGeneration((value) => value + 1);
                });
            }}
          />
        </>
      ) : (
        <p>{t('暂无可用图像模型。', 'No image models are available.')}</p>
      )}
    </Card>
  );
}
