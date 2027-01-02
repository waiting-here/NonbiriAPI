import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CopyValue } from '@shared/components/CopyValue';
import { LoadingState } from '@shared/components/States';
import { Field, Fold, Note } from '@shared/components/ui';
import { AgentError, AgentTime } from './AgentParts';
import { agentRoot } from './api';
import { getCodex, type CodexStatus } from './codexApi';

type Login = NonNullable<CodexStatus['login']>;

export function CodexLogin({ login }: { login: Login }) {
  const { t } = useTranslation();
  return (
    <>
      <p>{t('common.agent.codex.instruction')}</p>
      <a href="https://auth.openai.com/codex/device" target="_blank" rel="noreferrer">
        {t('common.agent.codex.openOfficial')}
      </a>
      {login.user_code ? (
        <>
          <Field label={t('common.agent.codex.code')} size="short">
            {(props) => (
              <input
                {...props}
                className="mono agent-login-code"
                readOnly
                value={login.user_code ?? ''}
                autoComplete="off"
              />
            )}
          </Field>
          <CopyValue
            value={login.user_code}
            label={t('common.agent.codex.code')}
            showValue={false}
          />
        </>
      ) : (
        <LoadingState />
      )}
      <p className="nb-small nb-muted">
        {t('common.agent.codex.expires')} <AgentTime value={login.expires_at * 1000} />
      </p>
      <Note>{t('common.agent.codex.keepPrivate')}</Note>
    </>
  );
}

// Fetch the code only in the operator's browser while the matching attempt is open.
export function ChatCodexLogin({ account, id }: { account: string; id: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <Fold title={t('common.agent.codex.showCode')} open={open} onOpenChange={setOpen}>
      {open ? <CurrentLogin key={id} account={account} id={id} /> : null}
    </Fold>
  );
}

function CurrentLogin({ account, id }: { account: string; id: string }) {
  const { t } = useTranslation();
  const matches = (login?: Login) =>
    login?.id === id && ['starting', 'pending'].includes(login.state);
  const query = useQuery({
    queryKey: [...agentRoot('admin', account), 'device-login', id],
    queryFn: ({ signal }) => getCodex(signal),
    retry: false,
    gcTime: 0,
    refetchInterval: (q) => (!q.state.error && matches(q.state.data?.login) ? 1500 : false),
  });
  if (query.error) return <AgentError error={query.error} onRetry={() => void query.refetch()} />;
  if (query.isPending) return <LoadingState />;
  const login = query.data.login;
  return login && matches(login) ? (
    <div className="nb-stack">
      <CodexLogin login={login} />
    </div>
  ) : (
    <p>{t('common.agent.codex.attemptEnded')}</p>
  );
}
