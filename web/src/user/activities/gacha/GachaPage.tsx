import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { UserPageGate } from '../../components/UserPageGate';
import { useUserSession } from '../../data';
import { GachaApp } from './GachaApp';
import { createGachaPort } from './api';

function AccountActivity({ account }: { account: string }) {
  const client = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  // A second input can arrive before the router renders its replacement entry.
  // Apply this selection now, and let the next location own its own selection.
  const [choice, setChoice] = useState<{ entry: string; id: string }>();
  const pool =
    choice?.entry === location.key
      ? choice.id
      : new URLSearchParams(location.search).get('pool') || 'permanent';
  function changePool(id: string) {
    setChoice({ entry: location.key, id });
    const search = new URLSearchParams(location.search);
    search.set('pool', id);
    void navigate(
      { pathname: location.pathname, search: search.toString(), hash: location.hash },
      { replace: true, preventScrollReset: true, state: location.state },
    );
  }
  const { i18n } = useTranslation();
  const english = i18n.language.startsWith('en');
  const port = useMemo(() => createGachaPort(client, account), [client, account]);
  return (
    <GachaApp
      poolSelection={[pool, changePool]}
      port={port}
      english={english}
      back={
        <Link className="nb-btn nb-btn--ghost" to="/activities">
          {english ? 'Back to activities' : '返回活动'}
        </Link>
      }
    />
  );
}
export function GachaPage() {
  const session = useUserSession();
  return (
    <UserPageGate>
      {session.data?.user && (
        <AccountActivity key={session.data.user.id} account={session.data.user.id} />
      )}
    </UserPageGate>
  );
}
