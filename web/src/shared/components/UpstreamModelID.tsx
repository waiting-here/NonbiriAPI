import { useTranslation } from 'react-i18next';
import './upstream-model-id.css';

export function UpstreamModelID({ value, className }: { value: string; className?: string }) {
  return (
    <bdi className={className ? 'nb-upstream-model ' + className : 'nb-upstream-model'}>
      {value.includes('  ') ? <SpacedID value={value} /> : value}
    </bdi>
  );
}

function SpacedID({ value }: { value: string }) {
  const { t } = useTranslation();
  return value.split(/( {2,})/).map((part, index) =>
    index % 2 === 0 ? (
      part
    ) : (
      <span key={index} className="nb-upstream-model__spaces" title={t('common.repeatedSpaces')}>
        {part}
      </span>
    ),
  );
}
