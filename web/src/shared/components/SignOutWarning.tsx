import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { RequestErrorText } from './States';
import { withWordBreaks } from './messageText';
import { isApiError, isUnauthorized } from '@shared/query/http';

export function SignOutWarning({ error }: { error: unknown }) {
  const { t } = useTranslation();
  const warning = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = warning.current;
    if (!node) return;
    const doc = node.ownerDocument;
    // The account menu is gone. Leave any focus moved elsewhere alone.
    if (doc.activeElement === doc.body) {
      node.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
  }, []);

  const network = isApiError(error) && error.code === 'network_error';
  return (
    <div role="alert" className="nb-signout-warning" ref={warning}>
      <p>
        {withWordBreaks(t(network ? 'common.signOutConnection' : 'common.signOutUnconfirmed'), [
          '确认',
          '退出',
          '刷新',
          '页面',
          '核对',
          '当前',
          '网络',
          '失败',
        ])}
      </p>
      {!network && (
        <p>
          {/* A refused sign-out is not an instruction to sign in. */}
          {isApiError(error) && isUnauthorized(error) && error.message ? (
            withWordBreaks(error.message, ['退出', '登录', '重试', '稍后'])
          ) : (
            <RequestErrorText
              error={error}
              keepTogether={['退出', '登录', '无效', '重试', '稍后']}
            />
          )}
        </p>
      )}
    </div>
  );
}
