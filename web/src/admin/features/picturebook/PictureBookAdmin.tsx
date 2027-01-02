import { PagePagination } from '@shared/operations/PagePagination';
import { usePageResults, revealPageResults } from '@shared/operations/usePageResults';
import { isApiError } from '@shared/query/http';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useBlocker } from 'react-router';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { stationSessionWrite } from '@shared/charityManagement';
import { EmptyState, ErrorState, LoadingState } from '@shared/components/States';
import {
  Button,
  Field,
  Fields,
  FilterBar,
  Fold,
  FormActions,
  Panel,
  PanelBody,
  PanelHead,
  StatusBadge,
  WrappingSelect,
} from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import { usePictureBookText } from '@shared/picturebook/copy';
import { useImageOperation } from '@shared/picturebook/useImageOperation';
import { useAdminSession } from '../../data';
import {
  getCatalog,
  getRefresh,
  getUpstream,
  refreshModels,
  type AdminModel,
  type CatalogFilter,
} from './adminApi';
import { UpstreamForm, type UpstreamDraftHandle } from './UpstreamForm';
import { ModelEditor, type ModelDraftHandle } from './ModelEditor';
import { RecoveryPanel } from './RecoveryPanel';
import { ModelBatchPanel } from './ModelBatchPanel';
import { useCatalogDrafts } from './useCatalogDrafts';
import { DiscoveryFailureDiagnostics } from './DiscoveryFailureDiagnostics';
import { discoveryError } from './discoveryError';
import '@shared/picturebook/picturebook.css';
import type { PictureBookSection } from '../../pages/LimitedActivitiesPage';

interface CatalogDraftHandle {
  saveDrafts: () => Promise<boolean>;
  discardDrafts: () => void;
}

const Catalog = forwardRef<
  CatalogDraftHandle,
  {
    readonly account: string;
    readonly onDirty: (dirty: boolean) => void;
    readonly onDraftCount: (count: number) => void;
    readonly onLocked: (locked: boolean) => void;
    readonly upstreamDirty: boolean;
    readonly upstreamLocked: boolean;
    readonly onRefreshed: () => Promise<void>;
  }
>(function Catalog(
  { account, onDraftCount, onDirty, onLocked, upstreamDirty, upstreamLocked, onRefreshed },
  ref,
) {
  const t = usePictureBookText(),
    client = useQueryClient();
  const [filter, setFilter] = useState<CatalogFilter>({
    q: '',
    type: 'image',
    configured: 'all',
    enabled: 'all',
    page: 1,
    page_size: 20,
  });

  const drafts = useCatalogDrafts(account, onRefreshed);
  const { entries, selected, batch, changed, checked, locked, reloading, reload, readFailure } =
    drafts;
  const [operationID, setOperationID] = useState('');
  const [pendingSelection, setPendingSelection] = useState<{ model: AdminModel | null } | null>(
    null,
  );
  const editorRefs = useRef<Record<string, ModelDraftHandle | null>>({});
  const completedRefresh = useRef('');

  const results = usePageResults(t('目录搜索结果', 'Catalog results'));
  const batchRegion = usePageResults(t('保存清单', 'Save list'));
  const editorRegion = usePageResults(t('编辑模型', 'Edit model'));
  const prompt = useRef<HTMLDivElement>(null);
  const draftDirty = changed.length > 0;
  const querySize = new TextEncoder().encode(filter.q).length;
  const tooLong = querySize > 128;
  const browsing = useRef(false);
  const finishSelection = (
    model: AdminModel | null,
    intent: 'edit' | 'browse' | 'discard' = 'edit',
  ) => {
    drafts.open(model, intent === 'discard');
    setPendingSelection(null);
    if (!model || intent === 'browse') return;
    const origin = document.activeElement;
    requestAnimationFrame(() => {
      if (document.activeElement === origin || document.activeElement === document.body)
        revealPageResults(editorRegion.id);
    });
  };
  const selectModel = (model: AdminModel | null, intent: 'edit' | 'browse' = 'edit') => {
    if (selected && entries[selected.id]?.dirty && selected.id !== model?.id) {
      setPendingSelection({ model });
      return;
    }
    finishSelection(model, intent);
  };
  useLayoutEffect(() => {
    if (pendingSelection) prompt.current?.focus();
  }, [pendingSelection]);
  const root = ['admin', 'picture-book', account, 'models'] as const;
  const models = useQuery({
    queryKey: [...root, filter],
    queryFn: ({ signal }) => stationSessionWrite(client, 'admin', () => getCatalog(filter, signal)),
    refetchOnWindowFocus: false,
    enabled: !tooLong,
    retry: false,
  });
  const discovery = useImageOperation('admin', refreshModels);
  const operation = useQuery({
    queryKey: ['admin', 'picture-book', account, 'refresh', operationID],
    queryFn: async ({ signal }) => {
      const result = await stationSessionWrite(client, 'admin', () =>
        getRefresh(operationID, signal),
      );
      if (result.state === 'succeeded')
        setFilter((current) =>
          current.page === 1 && !current.catalog_revision
            ? current
            : { ...current, page: 1, catalog_revision: undefined },
        );
      return result;
    },
    enabled: !!operationID,
    retry: false,
    refetchInterval: (query) =>
      query.state.error ||
      (query.state.data && ['succeeded', 'failed'].includes(query.state.data.state))
        ? false
        : 2000,
  });
  const state = operation.data?.state;
  const refreshActive =
    !!readFailure || reloading || discovery.locked || state === 'queued' || state === 'running';
  const anyDirty = draftDirty || batch.locked || discovery.locked;
  useEffect(() => onDirty(anyDirty), [anyDirty, onDirty]);

  const blocked = locked || refreshActive || upstreamLocked;
  const canSave =
    !refreshActive && !upstreamLocked && !upstreamDirty && !drafts.editorLocked && !batch.pending;
  useEffect(() => onDraftCount(changed.length), [changed.length, onDraftCount]);
  useEffect(() => onLocked(locked || refreshActive), [locked, refreshActive, onLocked]);
  useImperativeHandle(ref, () => ({
    saveDrafts: async () => {
      if (locked || !canSave) return false;
      if (changed.length > 1) {
        if (changed.length > 50 || changed.some((row) => !row.draft)) {
          revealPageResults(batchRegion.id);
          return false;
        }
        return drafts.saveBatch(true);
      }
      const first = changed[0];
      if (!first) return true;
      if (first.model.id !== selected?.id) finishSelection(first.model);
      return (await editorRefs.current[first.model.id]?.saveDraft()) ?? false;
    },
    discardDrafts: () => {
      if (locked || refreshActive) return;
      drafts.discardDrafts();
      setPendingSelection(null);
    },
  }));
  const openModelIDs = useRef<string[]>([]);
  useEffect(() => {
    openModelIDs.current = Object.keys(entries);
  }, [entries]);
  useEffect(() => {
    if (state === 'succeeded' && completedRefresh.current !== operationID) {
      completedRefresh.current = operationID;
      void reload({ ids: openModelIDs.current, reason: 'discovery' });
    }
  }, [operationID, state, reload]);
  const showBatch = drafts.choices.length > 0 || !!drafts.result || !!drafts.error || !!readFailure;
  const restart = () =>
    setFilter((current) => ({ ...current, page: 1, catalog_revision: undefined }));
  const goToBatch = (
    <Button variant="secondary" size="sm" onClick={() => revealPageResults(batchRegion.id)}>
      {readFailure ? (
        t('查看重读选项', 'Review reload options')
      ) : checked.length ? (
        <>
          {t('查看保存清单', 'Review save list')} ({checked.length}/50)
        </>
      ) : changed.length ? (
        <>
          {t('查看草稿', 'Review drafts')} ({changed.length})
        </>
      ) : (
        t('查看保存结果', 'Review save result')
      )}
    </Button>
  );
  return (
    <div className="picturebook-stack">
      <Panel>
        <PanelHead
          title={t('图像模型目录', 'Image model catalog')}
          description={t(
            '拉取使用已保存的服务地址和密钥，支持参数与尺寸自动配置。选择模型、填写价格后即可开放；刷新会保留已有价格和开放状态，不会自动开放新模型。',
            'Discovery uses the saved URL and key and automatically configures supported parameters and sizes. Choose a model, set prices and enable it. Refreshing preserves prices and availability and does not enable new models.',
          )}
          actions={
            <Button
              variant={
                (models.data?.total ?? 0) > 0 && !discovery.uncertain && state !== 'failed'
                  ? 'secondary'
                  : 'primary'
              }
              disabled={
                discovery.pending ||
                !!readFailure ||
                reloading ||
                state === 'queued' ||
                state === 'running' ||
                locked ||
                draftDirty ||
                upstreamDirty ||
                upstreamLocked
              }
              onClick={() => {
                if (!discovery.uncertain) setOperationID('');
                void discovery.run(discovery.input ?? {}, (result) => {
                  client.setQueryData(
                    ['admin', 'picture-book', account, 'refresh', result.id],
                    result,
                  );
                  setOperationID(result.id);
                });
              }}
            >
              {discovery.uncertain
                ? t('重试同一次模型拉取', 'Retry the same model refresh')
                : state === 'failed'
                  ? t('重新拉取模型目录', 'Start a new model refresh')
                  : t('拉取模型目录', 'Refresh model catalog')}
            </Button>
          }
        />
        <PanelBody>
          {draftDirty || upstreamDirty ? (
            <p role="status">
              {t(
                '请先保存或放弃草稿，再刷新模型目录。',
                'Save or discard drafts before refreshing the model catalog.',
              )}
            </p>
          ) : null}
          {discovery.uncertain ? (
            <p role="status">
              {t(
                '拉取回执尚未确认，请重试同一次操作。',
                'The refresh receipt is unconfirmed. Retry the same operation.',
              )}
            </p>
          ) : null}
          {discovery.error ? <ErrorState error={discovery.error} /> : null}
          {operation.error ? (
            <ErrorState error={operation.error} onRetry={() => void operation.refetch()} />
          ) : null}
          {operation.data?.state === 'failed' ? (
            <section role="alert" className="picturebook-discovery-error">
              <h3>{t('模型拉取失败', 'Model discovery failed')}</h3>
              <p>{discoveryError(operation.data.error_code, operation.data.http_status, t)}</p>
              {operation.data.http_status ? <p>HTTP {operation.data.http_status}</p> : null}
              <DiscoveryFailureDiagnostics operationID={operation.data.id} />
              <Fold plain title={t('诊断信息', 'Diagnostic information')}>
                <p>
                  {t('错误类别：', 'Error class: ')}
                  <code>{operation.data.error_code ?? 'unknown'}</code>
                </p>
                <p>
                  {t('操作编号：', 'Operation ID: ')}
                  <code>{operation.data.id}</code>
                </p>
              </Fold>
            </section>
          ) : operation.data ? (
            <p role="status">
              {state === 'succeeded'
                ? operation.data.model_count === 0
                  ? t(
                      '服务返回了空模型目录。请核对服务地址，或稍后再刷新。',
                      'The service returned an empty catalog. Check the service URL or refresh again later.',
                    )
                  : t('目录已更新，模型数：', 'Catalog updated. Models: ') +
                    formatCount(operation.data.model_count).display
                : t('正在等待或拉取模型目录。', 'Model discovery is queued or running.')}
            </p>
          ) : null}
          <FilterBar
            query={tooLong ? undefined : models}
            activeCount={
              Number(Boolean(filter.q)) +
              Number(filter.type !== 'image') +
              Number(filter.configured !== 'all') +
              Number(filter.enabled !== 'all')
            }
            search={
              <Field
                error={
                  tooLong
                    ? t(
                        '搜索内容用了 ' + querySize + ' 字节，最多 128 字节。',
                        'Search uses ' + querySize + ' bytes. The limit is 128.',
                      )
                    : undefined
                }
                label={t('搜索全部模型目录', 'Search the full model catalog')}
              >
                {(props) => (
                  <input
                    {...props}
                    placeholder={t('搜索全部模型目录', 'Search the full model catalog')}
                    value={filter.q}
                    onChange={(event) =>
                      setFilter((current) => ({
                        ...current,
                        q: event.target.value,
                        page: 1,
                        catalog_revision: undefined,
                      }))
                    }
                  />
                )}
              </Field>
            }
            secondaryAlwaysVisible
            secondary={
              <>
                <Field size="short" label={t('模型类型', 'Model type')}>
                  {(props) => (
                    <WrappingSelect
                      {...props}
                      value={filter.type}
                      onChange={(event) =>
                        setFilter((current) => ({
                          ...current,
                          type: event.target.value as CatalogFilter['type'],
                          page: 1,
                          catalog_revision: undefined,
                        }))
                      }
                      options={[
                        { value: 'image', label: t('图像', 'Image') },
                        { value: 'unknown', label: t('未分类', 'Unknown') },
                        { value: 'other', label: t('其他类型', 'Other types') },
                        { value: 'all', label: t('全部类型', 'All types') },
                      ]}
                    />
                  )}
                </Field>
                <Field size="short" label={t('配置状态', 'Configuration')}>
                  {(props) => (
                    <WrappingSelect
                      {...props}
                      value={filter.configured}
                      onChange={(event) =>
                        setFilter((current) => ({
                          ...current,
                          configured: event.target.value as CatalogFilter['configured'],
                          page: 1,
                          catalog_revision: undefined,
                        }))
                      }
                      options={[
                        { value: 'all', label: t('全部', 'All') },
                        { value: 'true', label: t('已配置', 'Configured') },
                        { value: 'false', label: t('未配置', 'Unconfigured') },
                      ]}
                    />
                  )}
                </Field>
                <Field size="short" label={t('开放状态', 'Availability')}>
                  {(props) => (
                    <WrappingSelect
                      {...props}
                      value={filter.enabled}
                      onChange={(event) =>
                        setFilter((current) => ({
                          ...current,
                          enabled: event.target.value as CatalogFilter['enabled'],
                          page: 1,
                          catalog_revision: undefined,
                        }))
                      }
                      options={[
                        { value: 'all', label: t('全部', 'All') },
                        { value: 'true', label: t('已开放', 'Enabled') },
                        { value: 'false', label: t('未开放', 'Disabled') },
                      ]}
                    />
                  )}
                </Field>
              </>
            }
          />

          <div className="picturebook-stack" {...results}>
            {tooLong ? null : models.isPending ? (
              <LoadingState />
            ) : models.error ? (
              isApiError(models.error) && models.error.status === 409 && filter.catalog_revision ? (
                <div role="alert">
                  <p>
                    {t(
                      '模型目录已更新。已选模型和草稿仍保留。',
                      'The catalog changed. Your selection and drafts are still here.',
                    )}
                  </p>
                  <Button variant="secondary" onClick={restart}>
                    {t('读取最新目录第一页', 'Load the latest first page')}
                  </Button>
                </div>
              ) : (
                <ErrorState error={models.error} onRetry={() => void models.refetch()} />
              )
            ) : null}
            {!tooLong && models.data ? (
              <p role="status" className="nb-small nb-muted">
                {t('匹配模型数：', 'Matching models: ')}
                {formatCount(models.data.total).display} · {filter.page}/
                {Math.max(1, Math.ceil(models.data.total / filter.page_size))}
              </p>
            ) : null}
            <Fields>
              <Field label={t('选择要配置的模型', 'Choose a model to configure')}>
                {(props) => (
                  <WrappingSelect
                    {...props}
                    disabled={blocked}
                    value={selected?.id ?? ''}
                    onPointerDown={() => {
                      browsing.current = false;
                    }}
                    onBlur={() => {
                      browsing.current = false;
                    }}
                    onKeyDown={(event) => {
                      // A closed native select fires change for every arrow or type-ahead key.
                      if (
                        event.key === 'Enter' &&
                        browsing.current &&
                        selected &&
                        !event.nativeEvent.isComposing
                      ) {
                        event.preventDefault();
                        revealPageResults(editorRegion.id);
                        return;
                      }
                      browsing.current =
                        !event.altKey &&
                        !event.ctrlKey &&
                        !event.metaKey &&
                        ([
                          'ArrowDown',
                          'ArrowUp',
                          'ArrowLeft',
                          'ArrowRight',
                          'Home',
                          'End',
                          'PageDown',
                          'PageUp',
                        ].includes(event.key) ||
                          (event.key.length === 1 && event.key !== ' '));
                    }}
                    onChange={(event) =>
                      selectModel(
                        models.data?.data.find((model) => model.id === event.target.value) ?? null,
                        browsing.current ? 'browse' : 'edit',
                      )
                    }
                    options={[
                      { value: '', label: t('请选择', 'Select a model') },
                      ...(selected && !models.data?.data.some((model) => model.id === selected.id)
                        ? [{ value: selected.id, label: selected.upstream_model_id }]
                        : []),
                      ...(models.data?.data.map((model) => ({
                        value: model.id,
                        label: [
                          model.upstream_model_id,
                          model.enabled ? t('已开放', 'Enabled') : t('未开放', 'Not enabled'),
                          ...(model.missing
                            ? [t('最新目录未返回', 'Missing from latest catalog')]
                            : []),
                        ].join(' · '),
                      })) ?? []),
                    ]}
                  />
                )}
              </Field>
            </Fields>
            {pendingSelection ? (
              <div
                role="alert"
                data-page-results=""
                tabIndex={-1}
                ref={prompt}
                className="picturebook-stack"
              >
                <p>
                  {t(
                    '当前模型还没保存。要把草稿留在本页吗？',
                    'This model has unsaved changes. Keep its draft on this page?',
                  )}
                </p>
                <FormActions>
                  <Button
                    variant="primary"
                    disabled={blocked}
                    onClick={() => finishSelection(pendingSelection.model)}
                  >
                    {t('保留草稿并切换', 'Keep draft and switch')}
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={blocked || upstreamDirty}
                    onClick={() => {
                      if (selected) void editorRefs.current[selected.id]?.saveDraft();
                    }}
                  >
                    {t('保存并切换', 'Save and switch')}
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={locked}
                    onClick={() => {
                      setPendingSelection(null);
                      revealPageResults(editorRegion.id);
                    }}
                  >
                    {t('继续编辑', 'Continue editing')}
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={blocked}
                    onClick={() => finishSelection(pendingSelection.model, 'discard')}
                  >
                    {t('放弃草稿并切换', 'Discard draft and switch')}
                  </Button>
                </FormActions>
              </div>
            ) : null}

            {showBatch ? <div className="picturebook-actions">{goToBatch}</div> : null}
            {!tooLong && models.data ? (
              <div className="picturebook-stack">
                <p className="nb-small nb-muted">
                  {t(
                    '勾选要一起保存的模型。跨页保留，最多 50 个。',
                    'Select up to 50 models across pages to save together.',
                  )}
                </p>
                {!models.data.data.length && filter.page > 1 ? (
                  <Button variant="secondary" onClick={restart}>
                    {t('返回第一页', 'Back to the first page')}
                  </Button>
                ) : null}
                {models.data.data.length === 0 ? (
                  <EmptyState
                    title={t('暂无匹配的模型', 'No matching models')}
                    body={t(
                      '请调整筛选条件，或点击右上角拉取最新模型目录。',
                      'Adjust the filters or refresh the model catalog.',
                    )}
                  />
                ) : (
                  <div className="picturebook-catalog-list">
                    {models.data.data.map((model) => (
                      <div
                        key={model.id}
                        className={`picturebook-catalog-row${selected?.id === model.id ? ' is-selected' : ''}`}
                      >
                        <Field label={model.upstream_model_id}>
                          {(props) => (
                            <input
                              {...props}
                              type="checkbox"

                              checked={entries[model.id]?.selected ?? false}
                              disabled={
                                blocked || (!entries[model.id]?.selected && checked.length >= 50)
                              }
                              onChange={(event) => drafts.toggle(model, event.target.checked)}
                            />
                          )}
                        </Field>
                        <div className="picturebook-actions">
                          <StatusBadge tone={model.enabled ? 'ok' : 'neutral'}>
                            {model.enabled ? t('已开放', 'Enabled') : t('未开放', 'Not enabled')}
                          </StatusBadge>
                          {model.missing ? (
                            <StatusBadge tone="warn">
                              {t('目录缺失', 'Missing from catalog')}
                            </StatusBadge>
                          ) : null}
                          <span className="nb-small nb-muted">
                            {t('草稿纸', 'Paper')} {model.price.paper} · {t('画笔', 'Brush')}{' '}
                            {model.price.brush}
                          </span>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={blocked}
                            onClick={() => selectModel(model)}
                          >
                            {selected?.id === model.id
                              ? t('正在配置', 'Editing')
                              : t('配置', 'Configure')}
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : null}
            <div className="picturebook-actions">
              {!tooLong && models.data && (
                <PagePagination
                  resultsId={results.id}
                  metadata={{
                    page: String(filter.page),
                    page_size: filter.page_size,
                    total_items: String(models.data.total),
                    total_pages: String(
                      Math.max(1, Math.ceil(models.data.total / filter.page_size)),
                    ),
                  }}
                  busy={locked || models.isFetching}
                  maxPage={1000n}
                  pageSizes={[20, 50, 100]}
                  onPageChange={(page) =>
                    setFilter((current) => ({
                      ...current,
                      page: Number(page),
                      catalog_revision: models.data?.revision,
                    }))
                  }
                  onPageSizeChange={(size) => {
                    if (size !== 10)
                      setFilter((current) => ({
                        ...current,
                        page: 1,
                        page_size: size,
                        catalog_revision: models.data?.revision,
                      }));
                  }}
                />
              )}
              {selected ? (
                <Button
                  variant="secondary"
                  disabled={blocked || models.isFetching}
                  onClick={() => {
                    setPendingSelection(null);
                    void reload({ ids: [selected.id], reason: 'discard' });
                  }}
                >
                  {entries[selected.id]?.dirty
                    ? t('放弃草稿并重新读取模型', 'Discard draft and reload model')
                    : t('重新读取选中模型', 'Reload selected model')}
                </Button>
              ) : null}
            </div>
          </div>
          <div className="picturebook-stack" {...batchRegion}>
            {readFailure ? (
              <div className="picturebook-stack">
                <p role="status">
                  {readFailure.reason === 'applied'
                    ? t(
                        '保存已成功，但没读到新版本。重读不会再次保存。',
                        'The save succeeded. Retry loading the new versions without saving again.',
                      )
                    : t(
                        '没有读到新版本，原有内容还在。',
                        'Could not load new versions. The previous values are still here.',
                      )}
                </p>
                <ErrorState error={readFailure.error} />
                <FormActions>
                  <Button
                    variant="secondary"
                    disabled={reloading}
                    onClick={() => void reload(readFailure)}
                  >
                    {t('重读模型', 'Retry reading models')}
                  </Button>
                  {readFailure.reason === 'discard' ? (
                    <Button variant="secondary" disabled={reloading} onClick={drafts.cancelDiscard}>
                      {t('保留原稿继续编辑', 'Keep draft and continue editing')}
                    </Button>
                  ) : null}
                </FormActions>
              </div>
            ) : null}
            {showBatch ? (
              <ModelBatchPanel
                choices={drafts.choices}
                result={drafts.result}
                error={drafts.error}
                pending={batch.pending}
                uncertain={batch.uncertain}
                locked={blocked}
                canWrite={canSave}
                onView={selectModel}
                onSelect={drafts.toggle}
                onReload={(id) => {
                  setPendingSelection(null);
                  void reload({ ids: [id], reason: 'discard' });
                }}
                onSubmit={() => {
                  setPendingSelection(null);
                  void drafts.saveBatch();
                }}
              />
            ) : null}
          </div>
        </PanelBody>
      </Panel>

      <div {...editorRegion}>
        {drafts.editors.map(({ model, epoch }) => (
          <div key={model.id} hidden={selected?.id !== model.id}>
            <ModelEditor
              ref={(handle) => {
                editorRefs.current[model.id] = handle;
              }}
              key={model.id + ':' + model.revision + ':' + epoch}
              value={model}
              disabled={batch.locked || refreshActive || upstreamLocked || upstreamDirty}
              onLocked={(value) => drafts.update(model.id, 'locked', value)}
              onDraft={(value) => drafts.update(model.id, 'draft', value)}
              onDirty={(value) => drafts.update(model.id, 'dirty', value)}
              onSaved={(receipt) => {
                drafts.clearIssues([receipt.id]);
                drafts.saved([receipt]);
                if (pendingSelection) {
                  finishSelection(pendingSelection.model);
                }
              }}
            />
          </div>
        ))}

        {selected ? (
          <div className="picturebook-actions">
            <Button variant="secondary" size="sm" onClick={() => revealPageResults(results.id)}>
              {t('返回模型目录', 'Back to catalog')}
            </Button>
            {showBatch ? goToBatch : null}
          </div>
        ) : null}
      </div>
    </div>
  );
});
type BookSections = {
  readonly section?: PictureBookSection;
  readonly schedule?: 'dirty' | 'locked';
  readonly reviewSection?: (section: PictureBookSection) => void;
};
export function AdminContent({
  account,
  section,
  schedule,
  reviewSection,
}: BookSections & { readonly account: string }) {
  const client = useQueryClient(),
    key = ['admin', 'picture-book', account, 'upstream'] as const;
  const t = usePictureBookText();
  const catalogRef = useRef<CatalogDraftHandle>(null);
  const upstreamRef = useRef<UpstreamDraftHandle>(null);
  const [modelDirty, setModelDirty] = useState(false);

  const [draftCount, setDraftCount] = useState(0);
  const leavePanel = useRef<HTMLDivElement>(null);
  const [upstreamDirty, setUpstreamDirty] = useState(false);
  const [modelLocked, setModelLocked] = useState(false);
  const [upstreamLocked, setUpstreamLocked] = useState(false);
  const [savingDrafts, setSavingDrafts] = useState(false);
  const anyDirty = modelDirty || upstreamDirty || !!schedule;
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      anyDirty &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search),
  );

  useLayoutEffect(() => {
    if (blocker.state === 'blocked' && !schedule) leavePanel.current?.focus();
  }, [blocker.state, schedule]);
  useEffect(() => {
    if (!anyDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [anyDirty]);
  const leaveAfterSave = async () => {
    if (savingDrafts) return;
    setSavingDrafts(true);
    try {
      if (modelDirty) {
        reviewSection?.('models');
        if (!(await catalogRef.current?.saveDrafts())) return;
      }
      if (upstreamDirty) {
        reviewSection?.('service');
        if (!(await upstreamRef.current?.saveDraft())) return;
      }
      if (blocker.state === 'blocked') blocker.proceed();
    } finally {
      setSavingDrafts(false);
    }
  };
  const discardAndLeave = () => {
    if (upstreamDirty) upstreamRef.current?.discardDraft();
    if (modelDirty) catalogRef.current?.discardDrafts();
    if (blocker.state === 'blocked') blocker.proceed();
  };
  const upstream = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => stationSessionWrite(client, 'admin', () => getUpstream(signal)),
    refetchOnWindowFocus: false,
    retry: false,
  });
  const refetchUpstream = upstream.refetch;
  const onRefreshed = useCallback(async () => {
    const result = await refetchUpstream();
    if (result.error) throw result.error;
  }, [refetchUpstream]);
  return (
    <div className="picturebook-stack">
      {blocker.state === 'blocked' && schedule ? (
        <ConfirmDialog
          open
          title={t('开放与兑换有未保存的改动', 'Unsaved availability settings')}
          description={
            schedule === 'locked'
              ? t('请先核对排期的保存结果。', 'Check the result of the availability save first.')
              : t(
                  '先核对开放时间和兑换价格，再决定是否保存。其他页签的草稿也会保留。',
                  'Review the schedule and exchange prices before leaving. Your other drafts are still here.',
                )
          }
          confirmLabel={t('查看开放与兑换', 'Review availability')}
          cancelLabel={t('继续编辑', 'Continue editing')}
          onCancel={() => blocker.reset()}
          onConfirm={() => {
            blocker.reset();
            reviewSection?.('exchange');
          }}
        >
          <Button
            variant="danger-outline"
            disabled={savingDrafts || modelLocked || upstreamLocked}
            onClick={discardAndLeave}
          >
            {t('放弃所有草稿并离开', 'Discard all drafts and leave')}
          </Button>
        </ConfirmDialog>
      ) : blocker.state === 'blocked' ? (
        <Panel>
          <PanelBody>
            <div role="alert" ref={leavePanel} tabIndex={-1} className="picturebook-stack">
              <p>
                {modelLocked || upstreamLocked
                  ? t('请先确认正在处理的操作结果。', 'Check the pending operation before leaving.')
                  : draftCount > 50
                    ? t(
                        '一次最多保存 50 个模型。请回到模型目录分批保存。',
                        'Return to the catalog to save up to 50 models at a time.',
                      )
                    : draftCount > 1
                      ? t(
                          '将一起保存全部 ' +
                            draftCount +
                            ' 份草稿，包括未勾选的改动。要分别保存，请回到模型目录。',
                          'This will save all ' +
                            draftCount +
                            ' edited models together, including unchecked drafts. Return to the catalog to save a selection.',
                        )
                      : t(
                          '绘本配置还有改动未保存。',
                          'Picture book settings have unsaved changes.',
                        )}
              </p>
              <FormActions>
                <Button
                  variant="primary"
                  disabled={savingDrafts || modelLocked || upstreamLocked || draftCount > 50}
                  onClick={() => void leaveAfterSave()}
                >
                  {draftCount > 1
                    ? t('保存所有改动并离开', 'Save all changes and leave')
                    : t('保存并离开', 'Save and leave')}
                </Button>
                <Button
                  variant="secondary"
                  disabled={savingDrafts || modelLocked || upstreamLocked}
                  onClick={discardAndLeave}
                >
                  {t('放弃草稿并离开', 'Discard drafts and leave')}
                </Button>
                <Button
                  variant="secondary"
                  disabled={savingDrafts}
                  onClick={() => {
                    blocker.reset();
                    if (modelDirty) reviewSection?.('models');
                    else if (upstreamDirty) reviewSection?.('service');
                  }}
                >
                  {t('继续编辑', 'Continue editing')}
                </Button>
              </FormActions>
            </div>
          </PanelBody>
        </Panel>
      ) : null}
      <div
        id="picture-book-panel-service"
        role="tabpanel"
        aria-labelledby="picture-book-tab-service"
        hidden={section !== undefined && section !== 'service'}
      >
        {upstream.isPending ? (
          <LoadingState />
        ) : upstream.error ? (
          <ErrorState error={upstream.error} onRetry={() => void upstream.refetch()} />
        ) : null}
        {upstream.data ? (
          <UpstreamForm
            ref={upstreamRef}
            key={upstream.data.revision}
            value={upstream.data}
            onDirty={setUpstreamDirty}
            onLocked={setUpstreamLocked}
            disabled={modelDirty || modelLocked || upstream.isFetching || upstream.isError}
            onSaved={() => {
              void client.invalidateQueries({ queryKey: key });
              void client.invalidateQueries({
                queryKey: ['admin', 'picture-book', account, 'controls'],
              });
              void client.invalidateQueries({
                queryKey: ['admin', 'picture-book', account, 'models'],
              });
            }}
            onReload={() => void upstream.refetch()}
          />
        ) : null}
      </div>
      <div
        id="picture-book-panel-models"
        role="tabpanel"
        aria-labelledby="picture-book-tab-models"
        hidden={section !== undefined && section !== 'models'}
      >
        {upstream.isPending ? (
          <LoadingState />
        ) : upstream.error ? (
          <ErrorState error={upstream.error} onRetry={() => void upstream.refetch()} />
        ) : !upstream.data?.configured ? (
          <Panel>
            <PanelBody>
              <EmptyState
                title={t('尚未配置生成服务', 'Service not configured')}
                body={t(
                  '请先在“图片生成服务”中配置服务，再读取模型目录。',
                  'Configure the Image generation service first, then load its model catalog.',
                )}
              />
            </PanelBody>
          </Panel>
        ) : null}
        {upstream.data?.configured ? (
          <>
            <Catalog
              ref={catalogRef}
              key={upstream.data.control?.id}
              account={account}
              onDirty={setModelDirty}
              onDraftCount={setDraftCount}
              onLocked={setModelLocked}
              upstreamDirty={upstreamDirty}
              upstreamLocked={upstreamLocked || upstream.isFetching || upstream.isError}
              onRefreshed={onRefreshed}
            />
          </>
        ) : null}
      </div>
      <div
        id="picture-book-panel-recovery"
        role="tabpanel"
        aria-labelledby="picture-book-tab-recovery"
        hidden={section !== undefined && section !== 'recovery'}
      >
        <RecoveryPanel account={account} />
      </div>
    </div>
  );
}
/** Compose inside the administrator LimitedActivitiesPage. */
export function PictureBookAdmin(props: BookSections) {
  const session = useAdminSession(),
    account = session.data?.admin.username;
  return account && !session.error ? (
    <AdminContent key={account} account={account} {...props} />
  ) : null;
}
