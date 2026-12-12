import { useState } from 'react';
import './reward-editor.css';
import { useTranslation } from 'react-i18next';
import { Button, Field, Sheet } from '@shared/components/ui';
import type { Asset } from './api';

export function RewardAssetSelect({
  assets,
  value,
  onChange,
  disabled,
}: {
  assets: Asset[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith('en');
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const name = (asset: Asset) => (english ? asset.name_en : asset.name);
  const current = assets.find((asset) => asset.id === value);
  const choices = open
    ? assets.filter((asset) =>
        [asset.name, asset.name_en, asset.id].some((s) =>
          s.toLowerCase().includes(search.trim().toLowerCase()),
        ),
      )
    : [];
  const label = t('common.rewards.asset');
  const close = () => {
    setOpen(false);
    setSearch('');
  };
  return (
    <>
      <Field label={label}>
        {(props) =>
          assets.length <= 20 ? (
            <select
              {...props}
              disabled={disabled}
              value={value}
              onChange={(event) => onChange(event.target.value)}
            >
              {!current && (
                <option value={value} disabled>
                  {value}
                </option>
              )}
              {assets.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {name(asset)}
                </option>
              ))}
            </select>
          ) : (
            <Button
              {...props}
              className="reward-picker-trigger"
              disabled={disabled}
              aria-label={label + ' · ' + (current ? name(current) : value)}
              aria-haspopup="dialog"
              onClick={() => setOpen(true)}
            >
              <span>{current ? name(current) : value}</span>
              <span>{english ? 'Choose' : '选择'}</span>
            </Button>
          )
        }
      </Field>
      <Sheet
        title={english ? 'Choose a reward' : '选择奖励'}
        open={open}
        closeLabel={t('common.close')}
        onClose={close}
      >
        <div className="reward-picker">
          <Field label={english ? 'Find a reward' : '查找奖励'}>
            {(props) => (
              <input
                {...props}
                type="search"
                value={search}
                placeholder={
                  english ? 'Search by English or Chinese name' : '输入奖励名、角色或英文名'
                }
                onChange={(event) => setSearch(event.target.value)}
              />
            )}
          </Field>
          {choices.length === 0 && (
            <p role="status">
              {english ? 'No matches. Try another name.' : '没有匹配项，试试别的名称。'}
            </p>
          )}
          <ul>
            {choices.map((asset) => (
              <li key={asset.id}>
                <button
                  type="button"
                  disabled={disabled}
                  aria-pressed={value === asset.id}
                  onClick={() => {
                    if (value !== asset.id) onChange(asset.id);
                    close();
                  }}
                >
                  <span>{name(asset)}</span>
                  {value === asset.id && <strong>{english ? 'Selected' : '已选'}</strong>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </Sheet>
    </>
  );
}
