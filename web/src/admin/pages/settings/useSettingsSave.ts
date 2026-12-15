import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { isPublicLogoURL, publicConfigOptions } from '@shared/query/publicConfig';
import { adminBrandingKey } from '../../branding';
import {
  adminCoreKeys,
  patchSiteSettings,
  type SiteConfigBundle,
} from '../../features/operations/core';
import { useRetainedOperation } from '../../features/operations/useRetainedOperation';
import { discordKey, discordStatusKey } from './discordRules';

export type SettingsUpdate = { expected_revision: string; values: SiteConfigBundle['values'] };

const configKey = publicConfigOptions('/admin/api/config').queryKey;
function affectsBrand(values: SiteConfigBundle['values']) {
  return 'site_name' in values || 'site_logo_url' in values;
}
function affectsConfig(values: SiteConfigBundle['values']) {
  return (
    affectsBrand(values) ||
    'artwork_r18_disabled' in values ||
    'registration_open' in values ||
    Object.keys(values).some(
      (key) => key.startsWith('legal_') || key.startsWith('charity_donation_notice_'),
    )
  );
}

export function useSettingsSave(
  refetch: UseQueryResult<SiteConfigBundle>['refetch'],
  clearDrafts: () => void,
) {
  const client = useQueryClient();
  return useRetainedOperation(
    async (input: SettingsUpdate, key, context) => {
      const result = await patchSiteSettings(input, key);
      context.assertCurrent();
      await client.cancelQueries({ queryKey: adminCoreKeys.settings, exact: true });
      context.assertCurrent();
      const refreshDiscord =
        discordKey in input.values || 'discord_registered_user_gate_exempt' in input.values;
      if (refreshDiscord) await client.cancelQueries({ queryKey: discordStatusKey, exact: true });
      if (affectsConfig(input.values))
        await client.cancelQueries({ queryKey: configKey, exact: true });
      if (affectsBrand(input.values))
        await client.cancelQueries({ queryKey: adminBrandingKey, exact: true });
      context.commit(() => {
        // A replay can confirm an older write after a newer revision was read.
        const current = client.getQueryData<SiteConfigBundle>(adminCoreKeys.settings);
        const superseded = current && BigInt(current.revision) > BigInt(result.revision);
        const values = superseded ? current.values : { ...current?.values, ...input.values };
        if (current && !superseded)
          client.setQueryData<SiteConfigBundle>(adminCoreKeys.settings, {
            ...current,
            revision: result.revision,
            values,
          });
        if (refreshDiscord)
          void client.invalidateQueries({ queryKey: discordStatusKey, exact: true });

        const brand = {
          ...(typeof values.site_name === 'string' && { siteName: values.site_name }),
          ...(typeof values.site_logo_url === 'string' && {
            siteLogoURL: isPublicLogoURL(values.site_logo_url) ? values.site_logo_url : '',
          }),
        };
        if (affectsBrand(input.values)) {
          // Only these two fields belong to the public login page.
          client.setQueryData<{ siteName: string; siteLogoURL: string }>(
            adminBrandingKey,
            (previous) => previous && { ...previous, ...brand },
          );
        }
        if (affectsConfig(input.values)) {
          client.setQueryData(
            configKey,
            (previous) =>
              previous && {
                ...previous,
                ...brand,
                ...(typeof values.artwork_r18_disabled === 'boolean' && {
                  artworkR18Disabled: values.artwork_r18_disabled,
                }),
              },
          );
        }
        clearDrafts();
      });
      return result;
    },
    async (input) => {
      if (affectsConfig(input.values))
        void client.invalidateQueries({ queryKey: configKey, exact: true });
      if (affectsBrand(input.values))
        void client.invalidateQueries({ queryKey: adminBrandingKey, exact: true });
      await refetch({ throwOnError: true });
    },
  );
}
