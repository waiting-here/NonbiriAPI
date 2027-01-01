import { useLongPending } from './QueryFeedback';
import { RetryButton } from '@shared/components/ui/Button';
import { Fold } from '@shared/components/ui/Fold';
import { useId, type ReactElement, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import {
  HttpStatusError,
  isApiError,
  isForbidden,
  isUnauthorized,
  isStewardPermissionDenied,
} from '@shared/query/http';
import { usePublicConfig } from '@shared/query/publicConfig';
import { actionLabel } from './actionLabel';
import { withWordBreaks } from './messageText';
import { Icon, type IconName } from './Icon';
import { Illustration, type IllustrationName } from './Illustration';

interface PageHeaderProps {
  eyebrow?: string;
  title: string | ReactElement;
  description?: string | ReactElement;
  actions?: ReactNode;
  icon?: IconName;
  back?: ReactNode;
  className?: string;
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  icon,
  back,
  className = '',
}: PageHeaderProps) {
  return (
    <div
      className={`page-header nb-page-header${className ? ` ${className}` : ''}`}
      data-component="page-header"
    >
      <div className="nb-page-header__lead">
        {icon ? (
          <span className="nb-page-header__icon">
            <Icon name={icon} />
          </span>
        ) : null}
        <div className="nb-page-header__copy">
          {back ? <div className="nb-page-header__back">{back}</div> : null}
          {eyebrow ? <p className="eyebrow nb-page-header__eyebrow">{eyebrow}</p> : null}
          <h1>{title}</h1>
          {description ? (
            <p className="page-description nb-page-header__description">{description}</p>
          ) : null}
        </div>
      </div>
      {actions ? (
        <div className="page-header-actions nb-page-header__actions">{actions}</div>
      ) : null}
    </div>
  );
}

/** Heading for a section embedded in another page, which already owns the h1. */
export function SectionHead({
  title,
  headingRef,
  description,
  actions,
  back,
}: {
  title: string;
  headingRef?: Ref<HTMLHeadingElement>;
  description?: string | ReactElement;
  actions?: ReactNode;
  back?: ReactNode;
}) {
  return (
    <div className="nb-section-head">
      <div className="nb-section-head__copy">
        {back ? <div className="nb-page-header__back">{back}</div> : null}
        <h2 ref={headingRef} tabIndex={headingRef ? -1 : undefined}>
          {title}
        </h2>
        {description ? <p className="nb-small nb-muted">{description}</p> : null}
      </div>
      {actions ? <div className="nb-section-head__actions">{actions}</div> : null}
    </div>
  );
}

export function LoadingState({ label }: { label?: string }) {
  const { t } = useTranslation();
  const long = useLongPending(true);
  return (
    <div className="state-panel nb-state nb-state--loading" role="status" aria-live="polite">
      <span className="nb-state__icon">
        <Icon name="spark" />
      </span>
      <span className="nb-state__body">
        <span className="loading-dot" aria-hidden="true" />
        <span>{long ? t('common.query.stillLoading') : (label ?? t('common.loading'))}</span>
      </span>
    </div>
  );
}

interface EmptyStateProps {
  title: string;
  body: string;
  action?: ReactNode;
  /** `search` suits "no results for these filters"; `done` suits "nothing left to do". */
  illustration?: IllustrationName;
}

export function EmptyState({ title, body, action, illustration = 'empty' }: EmptyStateProps) {
  return (
    <div className="state-panel empty-state nb-state">
      <span className="state-icon nb-state__icon nb-state__art" aria-hidden="true">
        <Illustration name={illustration} />
      </span>
      <div>
        <h2>{title}</h2>
        <p>{body}</p>
        {action ? <div className="state-actions">{action}</div> : null}
      </div>
    </div>
  );
}

export function RequestErrorText({
  error,
  keepTogether,
}: {
  error: unknown;
  keepTogether?: readonly string[];
}) {
  const text = useRequestErrorMessage(error);
  return keepTogether ? withWordBreaks(text, keepTogether) : text;
}

function useRequestErrorMessage(error: unknown) {
  const { t: translate, i18n } = useTranslation();
  const language = i18n?.resolvedLanguage ?? i18n?.language ?? 'en';
  if (isUnauthorized(error)) return translate('common.authRequired');
  if (isStewardPermissionDenied(error)) return translate('management.permissions.denied');
  if (isApiError(error) && error.code === 'elevated_required')
    return translate('common.elevationRequired');
  if (isForbidden(error)) return translate('common.forbidden');
  if (isApiError(error)) {
    switch (error.code) {
      case 'discord_access_frozen':
        return translate('common.discordAccessFrozen');
      case 'discord_access_unavailable':
        return translate('common.discordAccessUnavailable');
      case 'mfa_required':
        return translate('mfa.requiredError');
      case 'insufficient_credits':
      case 'insufficient_balance':
        return translate('common.insufficientBalance');
      case 'feature_disabled':
        return translate('common.featureDisabled');
      case 'charity_suspended':
        return translate('common.charitySuspended');
      case 'checkin_cap_reached':
        return translate('common.checkinCapReached');
      case 'network_error':
        return translate('common.networkError');
      case 'invalid_response':
        return translate('common.invalidResponse');
      case 'not_found':
        return translate('common.resourceNotFound');
      case 'rate_limited':
      case 'invalid_request':
      case 'payload_too_large':
      case 'upstream':
      case 'service_unavailable':
      case 'internal':
      case 'result_unknown':
      case 'resource_locked':
      case 'resource_limit_exceeded': {
        const codes = {
          rate_limited: 'common.rateLimited',
          invalid_request: 'common.responseErrors.invalid',
          payload_too_large: 'common.responseErrors.large',
          upstream: 'common.responseErrors.provider',
          service_unavailable: 'common.responseErrors.unavailable',
          internal: 'common.errorBody',
          result_unknown: 'common.operation.unknown',
          resource_locked: 'common.responseErrors.locked',
          resource_limit_exceeded: 'common.responseErrors.limit',
        };
        // Preserve localized field-specific recovery details when the server supplies them.
        if (error.message && (!language.startsWith('zh') || /[\u3400-\u9fff]/.test(error.message)))
          return error.message;
        return translate(codes[error.code]);
      }
      default:
        if (error instanceof HttpStatusError && error.status > 0) {
          return translate(
            error.status === 405 ? 'common.responseErrors.method' : 'common.responseErrors.http',
            { status: error.status },
          );
        }
        // The server message is already bounded and control-character cleaned
        // by the HTTP boundary. It remains useful for a stable, human-safe API
        // validation message without exposing diagnostic text by default.
        return error.message || translate('common.errorBody');
    }
  }
  return translate('common.errorBody');
}

interface ErrorDetail {
  label: string;
  text: string;
}

export function ErrorState({
  error,
  title,
  onRetry,
  retryRef,
  retryPending,
  retryLabel,
  keepTogether,
  detail,
}: {
  error: unknown;
  title?: string;
  onRetry?: () => void;
  retryRef?: Ref<HTMLButtonElement>;
  retryPending?: boolean;
  retryLabel?: string;
  keepTogether?: readonly string[];
  /** Explicitly supplied, already-cleaned detail for an authorized surface. */
  detail?: ErrorDetail;
}) {
  const { t } = useTranslation();
  const titleID = useId();
  const unauthorized = isUnauthorized(error);
  const retryTerms =
    onRetry && isApiError(error) && error.code === 'network_error'
      ? ['网络', '请求', '失败', '检查', '连接', '重试']
      : onRetry &&
          error instanceof HttpStatusError &&
          (error.code === 'method_not_allowed' || error.code === 'http_error')
        ? ['不支持', '请求方式', '请求失败']
        : undefined;
  return (
    <div
      className={`state-panel error-state nb-state nb-state--error${unauthorized ? ' nb-state--guest' : ''}`}
      role="alert"
    >
      <span className="state-icon nb-state__icon" aria-hidden="true">
        <Icon name="error" />
      </span>
      <div>
        <h2 id={title ? titleID : undefined}>
          {unauthorized
            ? withWordBreaks(t('common.authRequiredTitle'), ['需要', '登录'])
            : (title ?? t('common.error'))}
        </h2>
        <p>
          <RequestErrorText
            error={error}
            keepTogether={
              unauthorized ? ['当前', '会话', '登录', '继续'] : (keepTogether ?? retryTerms)
            }
          />
        </p>
        {unauthorized && (
          <a
            className="nb-btn nb-btn--secondary"
            href={import.meta.env.MODE === 'admin' ? '/' : '/api/auth/discord/start'}
          >
            {t('common.signIn')}
          </a>
        )}
        {detail ? (
          <Fold plain className="diagnostic" title={detail.label}>
            <p>{detail.text}</p>
          </Fold>
        ) : null}
        {onRetry && !unauthorized ? (
          <RetryButton
            ref={retryRef}
            type="button"
            pending={retryPending}
            onClick={onRetry}
            aria-describedby={title ? titleID : undefined}
          >
            {retryLabel ?? t('common.retry')}
          </RetryButton>
        ) : null}
      </div>
    </div>
  );
}

export function AuthRequired({ station }: { station: 'user' | 'admin' }) {
  const { t } = useTranslation();
  const config = usePublicConfig(station === 'user');
  const href = station === 'user' ? '/api/auth/discord/start' : undefined;
  const registrationClosed = station === 'user' && config.data?.registrationOpen === false;
  return (
    <div className="auth-panel nb-state nb-state--guest" role="status">
      <span className="auth-mark nb-state__icon" aria-hidden="true">
        <Icon name="account" />
      </span>
      <div>
        <h2>{withWordBreaks(t('common.authRequiredTitle'), ['需要', '登录'])}</h2>
        <p>
          {withWordBreaks(
            station === 'user' ? t('common.userSignInBody') : t('common.adminSignInBody'),
            ['使用', '登录', '管理', '服务', '模型'],
          )}
        </p>
        {registrationClosed ? (
          <p className="inline-notice">
            {withWordBreaks(t('common.registrationClosed'), [
              '注册',
              '关闭',
              '已有',
              '账号',
              '登录',
            ])}
          </p>
        ) : null}
        {href ? (
          <a className="nb-btn nb-btn--primary" href={href}>
            {t('common.signIn')}
          </a>
        ) : null}
      </div>
    </div>
  );
}

export function StatusBadge({
  active,
  label,
  danger = false,
}: {
  active: boolean;
  label?: string;
  danger?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <span className={`status-badge ${danger ? 'is-danger' : active ? 'is-active' : 'is-inactive'}`}>
      <span className="status-dot" aria-hidden="true" />
      {label ?? (active ? t('common.enabled') : t('common.disabled'))}
    </span>
  );
}

export function Card({
  children,
  className = '',
  ...label
}: {
  children: ReactNode;
  className?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}) {
  return (
    <section className={`card ${className}`} {...label}>
      {children}
    </section>
  );
}

export function ReadOnlyValue({ value }: { value: string }) {
  return <span className="read-only-value">{value || '—'}</span>;
}

export function ApiNotice({ children }: { children: ReactNode }) {
  return (
    <p className="inline-notice" role="status">
      {children}
    </p>
  );
}

// NoticePage is a full-page, single-message page used for site-wide states
// (maintenance, registration closed) that replace normal navigation.
export function NoticePage({
  titleKey,
  bodyKey,
  icon = 'maintenance',
  actions,
}: {
  titleKey: string;
  bodyKey: string;
  icon?: IconName;
  actions?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="state-panel notice-page nb-state nb-state--warning" role="status">
      {icon === 'maintenance' ? (
        <span className="state-icon nb-state__icon nb-state__art" aria-hidden="true">
          <Illustration name="maintenance" />
        </span>
      ) : (
        <span className="state-icon nb-state__icon" aria-hidden="true">
          <Icon name={icon} />
        </span>
      )}
      <div>
        <h1>{actionLabel(t(titleKey))}</h1>
        <p>{withWordBreaks(t(bodyKey))}</p>
        {actions ? <div className="state-actions">{actions}</div> : null}
      </div>
    </div>
  );
}

export function MutationState({ label }: { label: string }) {
  return (
    <div className="nb-state" role="status" aria-live="polite">
      <span className="nb-state__icon">
        <Icon name="spark" />
      </span>
      <p>{label}</p>
    </div>
  );
}

export function PageFooter({
  copyright,
  links,
  className = '',
}: {
  copyright?: ReactNode;
  links?: ReactNode;
  className?: string;
}) {
  return (
    <footer className={`nb-page-footer${className ? ` ${className}` : ''}`}>
      <span>{copyright}</span>
      {links ? <span className="nb-page-footer__links">{links}</span> : null}
    </footer>
  );
}

export function SectionNav({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <nav className="nb-section-nav" aria-label={label}>
      {children}
    </nav>
  );
}

export function MetricCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <section className="nb-metric-card">
      <span className="nb-metric-card__label">{label}</span>
      <strong className="nb-metric-card__value">{value}</strong>
      {hint ? <p className="nb-metric-card__hint">{hint}</p> : null}
    </section>
  );
}

export function Skeleton({
  className = '',
  style,
}: {
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <span
      className={`nb-skeleton${className ? ` ${className}` : ''}`}
      aria-hidden="true"
      style={style}
    />
  );
}
