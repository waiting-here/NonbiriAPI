import { useTranslation } from 'react-i18next';
import { ModelCallName } from '../ModelCallName';

export function BindingModelName({ value }: { value: string | null }) {
  const { t } = useTranslation();
  return (
    <span className="nb-workflow-id nb-binding-model">
      {value === null ? t('common.bindingPresets.deletedTarget') : <ModelCallName value={value} />}
    </span>
  );
}
