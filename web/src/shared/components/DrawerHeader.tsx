import { useTranslation } from 'react-i18next';
import { Icon } from './Icon';

export function DrawerHeader({ title, onClose }: { title: string; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="nb-drawer-heading">
      <strong aria-hidden="true">{title}</strong>
      <button
        type="button"
        className="nb-btn nb-btn--secondary nb-drawer-close"
        aria-label={t('shell.closeMenu')}
        onClick={onClose}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
