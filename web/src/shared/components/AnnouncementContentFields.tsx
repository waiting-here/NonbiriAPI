import { validTitleLength } from '@shared/operations/announcementDraft';
import { useTranslation } from 'react-i18next';
import { Field } from './ui/Field';
import { Fields } from './ui/Fields';

type ContentKey = 'title_zh' | 'title_en' | 'body_zh' | 'body_en';

export function AnnouncementContentFields({
  draft,
  onChange,
  onReview,
  disabled = false,
}: {
  draft: Record<ContentKey, string>;
  onChange: (key: ContentKey, value: string) => void;
  onReview: () => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Fields columns={2} className="announcement-body-editors">
      {(['zh', 'en'] as const).map((language) => {
        const title = `title_${language}` as const;
        const body = `body_${language}` as const;
        return (
          <Fields columns={1} key={language}>
            <Field
              error={
                validTitleLength(draft[title])
                  ? undefined
                  : t('management.announcements.titleTooLong')
              }
              label={t(
                language === 'zh'
                  ? 'management.announcements.chineseTitle'
                  : 'management.announcements.englishTitle',
              )}
            >
              {(field) => (
                <input
                  {...field}
                  lang={language}
                  value={draft[title]}
                  disabled={disabled}
                  onBlur={onReview}
                  onChange={(event) => onChange(title, event.target.value)}
                />
              )}
            </Field>
            <Field
              label={t(
                language === 'zh'
                  ? 'management.announcements.chineseMarkdown'
                  : 'management.announcements.englishMarkdown',
              )}
            >
              {(field) => (
                <textarea
                  {...field}
                  lang={language}
                  className="announcement-body-textarea"
                  rows={9}
                  value={draft[body]}
                  disabled={disabled}
                  onBlur={onReview}
                  onChange={(event) => onChange(body, event.target.value)}
                />
              )}
            </Field>
          </Fields>
        );
      })}
    </Fields>
  );
}
