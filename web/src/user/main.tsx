import { AriaProvider } from '@shared/components/AriaProvider';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@shared/theme/ThemeProvider';
import { ToastProvider } from '@shared/components/Toast';
import { TimeContextProvider } from '@shared/components/TimeContext';
import { publicConfigOptions } from '@shared/query/publicConfig';
import { createQueryClient } from '@shared/query/client';
import { gameAccount } from '@shared/query/gameAccount';
import { registerResourceAccount } from '@shared/query/http';
import '@shared/styles/index.css';
import '@shared/styles/stations/user-shell.css';
import './i18n';
import { router } from './routes';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Root element not found');
}

const queryClient = createQueryClient();
gameAccount.connect(queryClient);
registerResourceAccount(queryClient);
// The public site identity and maintenance state are needed on every user route.
void queryClient.prefetchQuery(publicConfigOptions());

createRoot(root).render(
  <StrictMode>
    <AriaProvider
      navigate={(href) => {
        void router.navigate(href);
      }}
    >
      <ThemeProvider>
        <ToastProvider>
          <QueryClientProvider client={queryClient}>
            <TimeContextProvider station="user">
              <RouterProvider router={router} />
            </TimeContextProvider>
          </QueryClientProvider>
        </ToastProvider>
      </ThemeProvider>
    </AriaProvider>
  </StrictMode>,
);
