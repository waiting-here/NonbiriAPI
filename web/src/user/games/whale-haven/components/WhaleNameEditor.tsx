import { useRef } from 'react';
import { soundEngine } from '../audio/soundEngine';
import { useWhaleText, whaleNameProblem } from '../copy';
import { pickRandomCuteWhaleName } from '../game/catalog';
import { Dices } from './Icons';

export type NameDraft = {
  initial: string;
  value: string;
  failure?: { current: string; message: string };
};
export type RenameWhale = (name: string, onError: (reason: string) => void) => Promise<boolean>;

interface WhaleNameEditorProps {
  current: string;
  busy: boolean;
  draft: NameDraft;
  onChange: (draft: NameDraft) => void;
  onClose: (restoreFocus: boolean) => void;
  onRename: RenameWhale;
}

export function WhaleNameEditor({
  current,
  busy,
  draft,
  onChange,
  onClose,
  onRename,
}: WhaleNameEditorProps) {
  const t = useWhaleText();
  const form = useRef<HTMLFormElement>(null);
  const changed = current !== draft.initial;
  const name = draft.value.trim();
  const problem = name ? whaleNameProblem(name, t) : t('请先输入昵称。', 'Enter a nickname.');
  const error = problem || (draft.failure?.current === current && draft.failure.message);

  function update(value: string) {
    onChange({ initial: draft.initial, value });
  }
  async function save() {
    if (busy || problem) return;
    if (await onRename(name, (message) => onChange({ ...draft, failure: { current, message } }))) {
      const active = document.activeElement;
      onClose(!!form.current && (form.current.contains(active) || active === document.body));
    }
  }

  return (
    <form
      ref={form}
      className="wh-name-editor"
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (!changed) void save();
      }}
    >
      {changed && (
        <small role="status">
          {t(`名字已改为「${current}」。`, `The saved name is now “${current}”.`)}
        </small>
      )}
      <div>
        <input
          value={draft.value}
          onChange={(event) => update(event.target.value)}
          readOnly={busy}
          autoFocus
          autoComplete="off"
          aria-label={t('鲸鱼昵称', 'Whale nickname')}
          aria-invalid={!!problem}
          aria-describedby={error ? 'wh-name-error' : undefined}
          className="hud-inline-input"
        />
        <button
          type="button"
          className="nb-btn nb-btn--sm"
          disabled={busy}
          title={t('随机可爱名字', 'Random name')}
          onClick={() => {
            soundEngine.play('ui_click');
            update(pickRandomCuteWhaleName(draft.value));
          }}
        >
          <Dices size={13} />
        </button>
      </div>
      {error && (
        <small className="wh-name-error" id="wh-name-error" role="alert">
          {error}
        </small>
      )}
      <div>
        <button
          type="button"
          className="nb-btn nb-btn--sm"
          disabled={busy}
          onClick={() => onClose(true)}
        >
          {changed ? t('保留现名', 'Keep current') : t('取消', 'Cancel')}
        </button>
        <button
          type={changed ? 'button' : 'submit'}
          className="nb-btn nb-btn--sm nb-btn--primary"
          disabled={busy || !!problem}
          onClick={changed ? () => void save() : undefined}
        >
          {changed ? t('使用我的名字', 'Use my draft') : t('保存', 'Save')}
        </button>
      </div>
    </form>
  );
}
