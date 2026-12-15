import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import '@mantine/spotlight/styles.css';
import './app.css';
import { createRoot } from 'react-dom/client';
import { MantineProvider } from '@mantine/core';
import { ModalsProvider } from '@mantine/modals';
import { Notifications } from '@mantine/notifications';
import { theme } from './theme';
import { App } from './App';
import { initMenus } from './lib/menu';

initMenus();
createRoot(document.getElementById('root')!).render(
  <MantineProvider theme={theme} defaultColorScheme="dark" forceColorScheme="dark">
    <ModalsProvider>
      <Notifications position="bottom-right" limit={5} />
      <App />
    </ModalsProvider>
  </MantineProvider>,
);
