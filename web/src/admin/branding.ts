import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@shared/query/http';
import { isPublicLogoURL } from '@shared/query/publicConfig';
import { record, string } from '@shared/operations/wire';

export const adminBrandingKey = ['admin-public-branding'] as const;

export function useAdminBranding() {
  return useQuery({
    queryKey: adminBrandingKey,
    queryFn: async ({ signal }) => {
      const value = record(
        await apiFetch<unknown>('/admin/api/branding', { signal }),
        ['site_name', 'site_logo_url'],
        'public branding',
      );
      const siteName = string(value.site_name, 'site name');
      const logo = string(value.site_logo_url, 'site logo');
      return { siteName, siteLogoURL: isPublicLogoURL(logo) ? logo : '' };
    },
    staleTime: 60_000,
    retry: false,
  });
}
