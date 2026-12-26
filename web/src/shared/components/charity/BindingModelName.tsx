import { useTranslation } from 'react-i18next';
import { UpstreamModelID } from '../UpstreamModelID';
import { ModelCallName } from '../ModelCallName';

export function BindingModelName({ value }: { value: string | null }) {
  const { t } = useTranslation();
  return (
    <span className="nb-workflow-id nb-binding-model">
      {value === null ? t('common.bindingPresets.deletedTarget') : <ModelCallName value={value} />}
    </span>
  );
}

export function BindingMapping({ model, upstream }: { model: string | null; upstream: string }) {
  return (
    <>
      <BindingModelName value={model} />{' '}
      <span className="nb-binding-source">
        ← <UpstreamModelID className="mono" value={upstream} />
      </span>
    </>
  );
}
