import { useLayoutEffect, useRef, useState, type ChangeEvent } from 'react';
import { useWhaleText } from '../copy';
import { Image as ImageIcon, Trash2, Upload } from './Icons';

function reveal(message: HTMLElement | null) {
  message?.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
}

type BackgroundPickerProps = {
  current: string | null;
  onChoose: (value: string | null) => void;
};

export function BackgroundPicker({ current, onChoose }: BackgroundPickerProps) {
  const t = useWhaleText();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pending = useRef<FileReader | null>(null);
  const [state, setState] = useState<'ready' | 'reading' | 'failed'>('ready');

  function cancelRead() {
    const reader = pending.current;
    pending.current = null;
    if (reader?.readyState === FileReader.LOADING) reader.abort();
  }
  useLayoutEffect(() => cancelRead, []);

  function choose(value: string | null) {
    cancelRead();
    onChoose(value);
  }

  function handleBgUpload(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    cancelRead();
    const reader = new FileReader();
    pending.current = reader;
    setState('reading');
    function failed() {
      if (pending.current !== reader) return;
      pending.current = null;
      setState('failed');
    }
    reader.onerror = reader.onabort = failed;
    reader.onload = async () => {
      if (pending.current !== reader) return;
      const url = reader.result;
      if (typeof url !== 'string' || !url) return failed();
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
      } catch {
        return failed();
      }
      // A choice can change while either the file or the image is loading.
      if (pending.current === reader) choose(url);
    };
    try {
      reader.readAsDataURL(file);
    } catch {
      failed();
    }
  }

  return (
    <>
      <h3 className="hud-panel-title">
        <ImageIcon size={16} aria-hidden="true" /> <span>{t('小筑背景', 'Scene art')}</span>
      </h3>
      <div style={{ fontSize: '0.76rem', opacity: 0.82, lineHeight: 1.45 }}>
        {t(
          '木屋背景会适应屏幕。也可以选用本机图片，只在当前页面显示。',
          'The cabin fits your screen. A picture from your device is only used on this page.',
        )}
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={handleBgUpload}
      />
      <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
        <button
          type="button"
          className={`nb-btn nb-btn--sm ${!current ? 'nb-btn--primary' : ''}`}
          onClick={() => choose(null)}
        >
          <span className="hud-action-art" aria-hidden="true">
            🏡
          </span>
          <span>
            {t('木屋', 'Cabin')}
            <wbr />
            {t('（默认）', ' (default)')}
          </span>
        </button>
        <button
          type="button"
          className={`nb-btn nb-btn--sm ${current === '__procedural__' ? 'nb-btn--primary' : ''}`}
          onClick={() => choose('__procedural__')}
        >
          <span className="hud-action-art" aria-hidden="true">
            🌊
          </span>
          <span>
            {t('蔚蓝', 'Blue')}
            <wbr />
            {t('浅湾', ' bay')}
          </span>
        </button>
        <button
          type="button"
          className="nb-btn nb-btn--sm"
          onClick={() => {
            if (pending.current) {
              cancelRead();
              setState('ready');
            }
            fileInputRef.current?.click();
          }}
        >
          <Upload size={13} />{' '}
          <span>
            {t('选择', 'Choose an')}
            <wbr />
            {t('图片', ' image')}
          </span>
        </button>
        {state === 'reading' && (
          <small role="status" ref={reveal}>
            {' '}
            {t('正在读取图片…', 'Opening the image…')}{' '}
          </small>
        )}
        {state === 'failed' && (
          <small role="alert" ref={reveal}>
            {t(
              '图片打不开，背景未变。请重新选择。',
              'Could not open that image. Your background is unchanged. Choose an image to retry.',
            )}
          </small>
        )}
        {current && current !== '__procedural__' && (
          <button
            type="button"
            className="nb-btn nb-btn--sm nb-btn--danger"
            onClick={() => choose(null)}
          >
            <Trash2 size={13} />{' '}
            <span>
              {t('移除', 'Remove')}
              <wbr />
              {t('图片', ' image')}
            </span>
          </button>
        )}
      </div>
    </>
  );
}
