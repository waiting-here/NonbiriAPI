import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { KeyBindingView } from '../types';
import type { RouteModel } from '../connections/modelNames';
import './route-preview.css';

export interface SourceLabel {
  service: string;
  label?: string;
  head?: string;
  tail?: string;
  upstream: string;
}

function RouteDestination({ upstream }: { upstream: string }) {
  return (
    <span className="personal-route__destination">
      <span aria-hidden="true" className="personal-route__arrow">
        →
      </span>{' '}
      <bdi className="personal-route__upstream core-mono">{upstream}</bdi>
    </span>
  );
}

export function ModelPair({ name, upstream }: { name: ReactNode; upstream: string }) {
  return (
    <span className="personal-route__pair core-mono">
      <bdi>{name}</bdi> <RouteDestination upstream={upstream} />
    </span>
  );
}

export function SourcePath({ source }: { source: SourceLabel }) {
  return (
    <span className="personal-route__source">
      <span className="personal-route__service">
        <span>{source.service}</span>
        {source.label ? <span className="personal-route__label">{source.label}</span> : null}
        {source.head || source.tail ? (
          <bdi className="core-mono">
            {source.head}…{source.tail}
          </bdi>
        ) : null}
      </span>
      <RouteDestination upstream={source.upstream} />
    </span>
  );
}

export function PreviewSources({ preview }: { preview: KeyBindingView[] }) {
  return (
    <span className="personal-route__sources">
      {preview.map((item) => (
        <SourcePath
          key={item.target_id ?? item.id}
          source={{
            service: item.connection_name || item.endpoint_note || item.endpoint_base_url,
            label: item.credential_note || item.key_note,
            head: item.display_head,
            tail: item.display_tail,
            upstream: item.upstream_model_id,
          }}
        />
      ))}
    </span>
  );
}

export function RoutePreview({
  name,
  existing,
  sources,
  adding = false,
}: {
  name: ReactNode;
  existing?: RouteModel;
  sources?: SourceLabel[];
  adding?: boolean;
}) {
  const { t } = useTranslation();
  const preview = existing?.browse?.preview;
  return (
    <div className="personal-route">
      <div className="personal-route__name">{name}</div>
      <span aria-hidden="true" className="personal-route__arrow">
        →
      </span>
      <div className="personal-route__paths">
        {existing ? (
          <div className="personal-route__known">
            <div className="personal-route__caption">
              <span>{t('user.models.originalSource')}</span>
              <Link
                target="_blank"
                rel="noopener"
                to={'/models?model_id=' + encodeURIComponent(existing.id)}
              >
                {t('user.models.open')}
              </Link>
            </div>
            {preview?.length ? (
              <PreviewSources preview={preview} />
            ) : preview ? (
              <span className="nb-small nb-muted">{t('user.models.noSource')}</span>
            ) : null}
          </div>
        ) : null}
        {sources?.length ? (
          <div className="personal-route__new">
            <span className="personal-route__caption">
              {t(adding ? 'user.models.addedSource' : 'user.models.sourcePath')}
            </span>
            {sources.map((source, i) => (
              <SourcePath key={i} source={source} />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
