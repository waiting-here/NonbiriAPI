import { useState } from 'react';
import { Button, Field, Fields, Fold, FormActions } from '@shared/components/ui';
import { useQuery } from '@tanstack/react-query';
import { ErrorState, LoadingState } from '@shared/components/States';
import { FatFishCanvas } from '@shared/fatfish/FatFishCanvas';
import { useFatFishText } from './copy';
import {
  getLevel,
  getVersion,
  listLevels,
  listVersions,
  type LevelRecord,
  type VersionRecord,
} from './api';

export function VersionPicker({
  value,
  change,
  fill,
  canFill,
}: {
  value: string;
  change(value: string): void;
  fill(level: LevelRecord): void;
  canFill: boolean;
}) {
  const text = useFatFishText();
  const [levelPage, setLevelPage] = useState(1),
    [versionPage, setVersionPage] = useState(1);
  const [selection, setSelection] = useState<LevelRecord | null>(null);
  const picked = useQuery({
    queryKey: ['fatfish', 'version', value],
    queryFn: () => getVersion(value),
    enabled: !!value,
  });
  const levelID = selection?.id ?? picked.data?.level_id ?? '';
  const levels = useQuery({
    queryKey: ['fatfish', 'levels', levelPage],
    queryFn: () => listLevels(levelPage),
  });
  const listed = levels.data?.items.find((level) => level.id === levelID);
  const offPage = useQuery({
    queryKey: ['fatfish', 'level', levelID],
    queryFn: () => getLevel(levelID),
    enabled: !!levelID && !listed && !selection && !!levels.data,
  });
  const active = listed ?? selection ?? offPage.data;
  const versions = useQuery({
    queryKey: ['fatfish', 'versions', levelID, versionPage],
    queryFn: () => listVersions(levelID, versionPage),
    enabled: !!levelID,
  });
  const onPage = versions.data?.items.find((entry) => entry.id === value);
  const choice = picked.data ?? onPage;
  const verified = versions.data?.items.find(
    (entry) => (entry.playtest_summary?.best_stars ?? 0) > 0,
  );
  const summary = (entry: VersionRecord) =>
    entry.version_number && entry.duration_seconds
      ? text('version_summary', {
          number: entry.version_number,
          stars: entry.playtest_summary?.best_stars ?? 0,
          seconds: entry.duration_seconds,
        })
      : text('version_away');
  return (
    <div className="fatfish-version-picker">
      <Fields>
        <div>
          <Field label={text('level')}>
            {(props) => (
              <select
                {...props}
                value={levelID}
                onChange={(event) => {
                  const id = event.target.value;
                  setSelection(levels.data?.items.find((level) => level.id === id) ?? null);
                  setVersionPage(1);
                  change('');
                }}
              >
                <option value="">{text('choose_a_level')}</option>
                {levels.data?.items.map((level) => (
                  <option key={level.id} value={level.id}>
                    {level.title}
                  </option>
                ))}
                {levelID && !listed ? (
                  <option value={levelID}>{active?.title ?? text('level_away')}</option>
                ) : null}
              </select>
            )}
          </Field>
          {levelPage > 1 || levels.data?.has_more ? (
            <FormActions>
              <button
                type="button"
                disabled={levelPage <= 1}
                onClick={() => setLevelPage(levelPage - 1)}
              >
                {text('previous_levels')}
              </button>
              <button
                type="button"
                disabled={!levels.data?.has_more}
                onClick={() => setLevelPage(levelPage + 1)}
              >
                {text('next_levels')}
              </button>
            </FormActions>
          ) : null}
          {levels.error ? (
            <ErrorState error={levels.error} onRetry={() => void levels.refetch()} />
          ) : null}
          {offPage.error && !active ? (
            <ErrorState error={offPage.error} onRetry={() => void offPage.refetch()} />
          ) : null}
        </div>
        {levelID ? (
          <div>
            <Field label={text('immutable_version')}>
              {(props) => (
                <select
                  {...props}
                  value={value}
                  onChange={(event) => {
                    if (active) setSelection(active);
                    change(event.target.value);
                  }}
                >
                  <option value="">{text('choose_a_version')}</option>
                  {versions.data?.items.map((version) => (
                    <option key={version.id} value={version.id}>
                      {summary(version)}
                    </option>
                  ))}
                  {value && !onPage ? (
                    <option value={value}>
                      {picked.data ? summary(picked.data) : text('version_away')}
                    </option>
                  ) : null}
                </select>
              )}
            </Field>
            {versionPage > 1 || versions.data?.has_more ? (
              <FormActions>
                <button
                  type="button"
                  disabled={versionPage <= 1}
                  onClick={() => setVersionPage(versionPage - 1)}
                >
                  {text('previous_versions')}
                </button>
                <button
                  type="button"
                  disabled={!versions.data?.has_more}
                  onClick={() => setVersionPage(versionPage + 1)}
                >
                  {text('next_versions')}
                </button>
              </FormActions>
            ) : null}
            {versions.error ? (
              <ErrorState error={versions.error} onRetry={() => void versions.refetch()} />
            ) : null}
          </div>
        ) : null}
      </Fields>
      {levelID && versions.data && !versions.data.items.length && versionPage === 1 ? (
        <p>{text('version_none')}</p>
      ) : null}
      {levelID && versions.data?.items.length && !verified && !value ? (
        <p>{text('version_page_hint')}</p>
      ) : null}
      {value && picked.isLoading && !choice ? <LoadingState /> : null}
      {picked.error ? (
        <>
          <p>{text('version_missing')}</p>
          <ErrorState error={picked.error} onRetry={() => void picked.refetch()} />
        </>
      ) : null}
      {choice || verified || (active && canFill) ? (
        <div className="ff-version-preview">
          {picked.data?.content ? (
            <div>
              <FatFishCanvas decorative level={picked.data.content} />
            </div>
          ) : null}
          <div>
            {choice ? (
              <>
                <strong>{summary(choice)}</strong>
                {(choice.playtest_summary?.best_stars ?? 0) < 1 ? (
                  <p>{text('version_test_hint')}</p>
                ) : null}
                <Fold plain title={text('version_details')}>
                  <code>{choice.content_hash}</code>
                </Fold>
              </>
            ) : null}
            {active && canFill ? <p>{text('version_changed')}</p> : null}
            <FormActions>
              {verified && verified.id !== value ? (
                <Button variant="secondary" onClick={() => change(verified.id)}>
                  {text('version_recommended')}
                </Button>
              ) : null}
              {active && canFill ? (
                <Button variant="secondary" onClick={() => fill(active)}>
                  {text('fill_node_text')}
                </Button>
              ) : null}
            </FormActions>
          </div>
        </div>
      ) : null}
    </div>
  );
}
