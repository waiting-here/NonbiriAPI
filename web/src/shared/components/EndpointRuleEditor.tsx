import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ENDPOINT_TAGS, type EndpointTagRule } from '@shared/operations/endpoints';
import { usePageTurnOnMount } from '@shared/operations/usePageResults';
import { Button, ChoiceRow, Field, Fields, FormActions, Note, Segmented } from './ui';
import { focusPanelStart } from './overlayBehavior';
import { ErrorState, LoadingState } from './States';
import { mergeRuleTags, submittedRule, type RuleDraft } from './endpointRuleDraft';

export interface RuleCheck {
  current: EndpointTagRule | null | undefined;
  error: unknown;
  retry: () => void;
}

type RuleText = (rule: EndpointTagRule) => string;
function CompareRules({
  editor,
  review,
  describe,
  adopt,
  reveal,
}: {
  editor: RuleDraft;
  review: RuleCheck;
  describe: RuleText;
  adopt: (draft: RuleDraft | null) => void;
  reveal: (node: HTMLElement | null) => void;
}) {
  const { t } = useTranslation();
  const { current, error, retry } = review;
  const mine = submittedRule(editor.rule);
  const merged = mergeRuleTags(editor, current ?? null);
  const line = (name: string, rule: EndpointTagRule | null) => (
    <div>
      <dt>{name}</dt>
      <dd>{rule ? describe(rule) : t('management.endpoints.rules.absent')}</dd>
    </div>
  );
  return (
    <section
      ref={reveal}
      className="endpoint-rule-review nb-stack"
      data-page-results=""
      tabIndex={-1}
      role="group"
      aria-label={t('management.endpoints.rules.review')}
    >
      <h4>{t('management.endpoints.rules.review')}</h4>
      <code>{current?.pattern ?? mine.pattern}</code>
      <p>{t('management.endpoints.rules.conflict')}</p>
      {error ? (
        <>
          <ErrorState error={error} onRetry={retry} />
          <FormActions>
            <Button type="button" onClick={() => adopt(null)}>
              {t('management.endpoints.rules.discard')}
            </Button>
          </FormActions>
        </>
      ) : current === undefined ? (
        <LoadingState />
      ) : (
        <>
          <dl>
            {line(t('management.endpoints.rules.initial'), editor.original)}
            {line(t('management.endpoints.rules.current'), current)}
            {line(t('management.endpoints.rules.mine'), mine)}
            {merged ? line(t('management.endpoints.rules.merged'), merged) : null}
          </dl>
          <FormActions>
            <Button
              type="button"
              onClick={() => adopt(current ? { original: current, rule: current } : null)}
            >
              {t(
                current
                  ? 'management.endpoints.rules.useCurrent'
                  : 'management.endpoints.rules.discard',
              )}
            </Button>
            {merged ? (
              <Button type="button" onClick={() => adopt({ original: current, rule: merged })}>
                {t('management.endpoints.rules.merge')}
              </Button>
            ) : null}
            <Button
              type="button"
              onClick={() =>
                adopt({
                  original: current,
                  rule: { ...editor.rule, pattern: current?.pattern ?? mine.pattern },
                })
              }
            >
              {t('management.endpoints.rules.keepMine')}
            </Button>
          </FormActions>
        </>
      )}
    </section>
  );
}

export function EndpointRuleEditor({
  editorRef,
  editor,
  busy,
  review,
  invalidRequest,
  label,
  describe,
  onChange,
  onSave,
  onClose,
  reviewed,
}: {
  editorRef: RefObject<HTMLFormElement | null>;
  editor: RuleDraft;
  busy: boolean;
  review?: RuleCheck;
  invalidRequest: boolean;
  label: (tag: string) => string;
  describe: RuleText;
  onChange: (draft: RuleDraft, reviewed?: boolean) => void;
  onSave: (rule: EndpointTagRule) => void;
  onClose: () => void;
  reviewed: boolean;
}) {
  const { t } = useTranslation();
  const pattern = useRef<HTMLInputElement>(null);
  const editing = !!editor.original;
  useLayoutEffect(() => {
    if (editing) focusPanelStart(editorRef);
  }, [editing, editorRef]);
  const [attempted, setAttempted] = useState(false);
  const turn = usePageTurnOnMount();
  const incomplete =
    !editor.rule.pattern.trim().startsWith('*.') || editor.rule.pattern.trim().length <= 2;
  const invalidPattern = (!editor.original && invalidRequest) || (attempted && incomplete);
  const missingTag = attempted && editor.rule.action === 'add' && !editor.rule.tags.length;
  const update = (change: Partial<EndpointTagRule>) => {
    onChange({ ...editor, rule: { ...editor.rule, ...change } });
  };
  return (
    <form
      ref={editorRef}
      aria-label={t(editing ? 'management.endpoints.rules.edit' : 'management.endpoints.rules.add')}
      tabIndex={-1}
      data-page-results=""
      className="endpoint-rule-editor nb-stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || review) return;
        setAttempted(true);
        if (incomplete) {
          pattern.current?.focus();
          return;
        }
        if (editor.rule.action === 'add' && !editor.rule.tags.length) {
          event.currentTarget.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus();
          return;
        }
        turn.request();
        onSave(submittedRule(editor.rule));
      }}
    >
      <h3>
        {t(editor.original ? 'management.endpoints.rules.edit' : 'management.endpoints.rules.add')}
        {editor.original ? (
          <>
            {' '}
            <code>{editor.original.pattern}</code>
          </>
        ) : null}
      </h3>
      {reviewed ? <Note role="status">{t('management.endpoints.rules.reviewed')}</Note> : null}
      <fieldset className="endpoint-rule-editor__fields nb-stack" disabled={busy || !!review}>
        <Fields>
          {!editing ? (
            <Field
              label={t('management.endpoints.rules.pattern')}
              help={t('management.endpoints.rules.patternHelp')}
              error={invalidPattern ? t('management.endpoints.rules.needsPattern') : undefined}
            >
              {(field) => (
                <input
                  {...field}
                  type="text"
                  autoFocus
                  ref={pattern}
                  required
                  value={editor.rule.pattern}
                  placeholder="*.example.com"
                  autoCapitalize="none"
                  spellCheck={false}
                  onChange={(event) => update({ pattern: event.target.value })}
                />
              )}
            </Field>
          ) : null}
          <Segmented
            disabled={busy}
            label={t('management.endpoints.rules.action')}
            value={editor.rule.action}
            onChange={(action) => update({ action })}
            options={[
              { value: 'add', label: t('management.endpoints.rules.addTags') },
              { value: 'remove', label: t('management.endpoints.rules.clearTags') },
            ]}
          />
          {editor.rule.action === 'add' ? (
            <fieldset className="endpoint-rule-tags" aria-invalid={missingTag || undefined}>
              <legend>{t('management.endpoints.rules.chooseTags')}</legend>
              {missingTag ? (
                <Note role="alert" tone="bad">
                  {t('management.endpoints.rules.needsTag')}
                </Note>
              ) : null}
              <div className="endpoint-rule-tags__options">
                {ENDPOINT_TAGS.map((tag) => (
                  <ChoiceRow
                    key={tag}
                    label={label(tag)}
                    checked={editor.rule.tags.includes(tag)}
                    disabled={busy}
                    onChange={(checked) =>
                      update({
                        tags: checked
                          ? [...editor.rule.tags, tag]
                          : editor.rule.tags.filter((value) => value !== tag),
                      })
                    }
                  />
                ))}
              </div>
              {editor.rule.tags.includes('mainstream') ? (
                <p className="nb-muted">{t('management.endpoints.rules.mainstreamHelp')}</p>
              ) : null}
            </fieldset>
          ) : (
            <Note>{t('management.endpoints.rules.clearHelp')}</Note>
          )}
        </Fields>

        <FormActions>
          <Button type="submit" variant="primary">
            {t('management.endpoints.rules.save')}
          </Button>
          <Button type="button" onClick={onClose}>
            {t('common.cancel')}
          </Button>
        </FormActions>
      </fieldset>
      {review ? (
        <CompareRules
          editor={editor}
          review={review}
          reveal={turn.reveal}
          describe={describe}
          adopt={(next) => {
            if (!next) {
              onClose();
              return;
            }
            onChange(next, true);
            focusPanelStart(editorRef);
          }}
        />
      ) : null}
    </form>
  );
}
