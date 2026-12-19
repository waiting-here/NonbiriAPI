import { useTranslation } from 'react-i18next';
import { Icon } from './Icon';

export function DrawerHeader({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="nb-drawer-heading">
      <strong aria-hidden="true">{t('shell.menuTitle')}</strong>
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
