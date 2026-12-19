import { LimitedActivitiesPage } from './LimitedActivitiesPage';
import { PictureBookAdmin } from '../features/picturebook/PictureBookAdmin';

export function PictureBookSettingsPage() {
  return (
    <LimitedActivitiesPage>
      {(section, pending, review) => (
        <PictureBookAdmin section={section} schedule={pending} reviewSection={review} />
      )}
    </LimitedActivitiesPage>
  );
}
