import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { economySessionRequest } from '../../user/features/economy/queries';
import { attendanceKeys, listAttendance, type AttendanceListStatus } from './api';

export function useSiteMidnightRefetch(
  siteDate: string | undefined,
  offsetMinutes: number | undefined,
  enabled: boolean,
  refetch: () => unknown,
) {
  useEffect(() => {
    if (!siteDate || offsetMinutes === undefined || !enabled) return;
    const midnight = Date.parse(siteDate + 'T00:00:00Z') - offsetMinutes * 60_000 + 86_400_000;
    const delay = Math.min(2_147_483_647, Math.max(1000, midnight - Date.now()));
    const timer = window.setTimeout(() => void refetch(), delay);
    const checkWakeup = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() >= midnight) void refetch();
    };
    document.addEventListener('visibilitychange', checkWakeup);
    window.addEventListener('focus', checkWakeup);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', checkWakeup);
      window.removeEventListener('focus', checkWakeup);
    };
  }, [siteDate, offsetMinutes, enabled, refetch]);
}

export function useAttendancePage(
  admin: boolean,
  account: string,
  enabled = true,
  status?: AttendanceListStatus,
) {
  const client = useQueryClient();
  const isHistory = admin && status === 'ended';
  const pager = useUrlPagePager({
    station: admin ? 'admin' : 'user',
    listType: isHistory ? 'attendance.history' : 'attendance',
    scopeKey: account,
    scopeReady: enabled && !!account,
    pageParam: isHistory ? 'history_page' : 'attendance_page',
    pageSizeParam: isHistory ? 'history_page_size' : 'attendance_page_size',
  });
  const query = useQuery({
    queryKey: status
      ? [...attendanceKeys.root(admin, account), status, pager.page, pager.pageSize]
      : [...attendanceKeys.root(admin, account), pager.page, pager.pageSize],
    queryFn: ({ signal }) =>
      admin
        ? listAttendance('admin', pager.page, pager.pageSize, signal, status)
        : economySessionRequest(
            client,
            () => listAttendance({ account }, pager.page, pager.pageSize, signal),
            account,
          ),
    enabled: enabled && !!account,
  });
  useSiteMidnightRefetch(
    query.data?.site_date,
    query.data?.timezone_offset_minutes,
    enabled,
    query.refetch,
  );
  return { query, pager };
}
