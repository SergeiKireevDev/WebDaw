import { useEffect } from 'react';
import { Box, Center, Loader, Splitter } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { get, live, runFrame, set, useDaw } from './state/store';
import { api, connect, fetchProject, NotAuthorised } from './state/actions';
import { errMsg, toast } from './lib/ui';
import { ContextMenuHost } from './lib/menu';
import { PPQ, songEnd } from './lib/util';
import { Header } from './components/Header';
import { Arrangement } from './components/arrange/Arrangement';
import { Panels, MobileNav } from './components/Panels';
import { CommentsSide, CommentsDrawer } from './components/Comments';
import { CommentModal } from './components/CommentModal';
import { Palette } from './components/Palette';
import { Login } from './components/Login';
import { useShortcuts } from './shortcuts';
import type { Registry } from './lib/types';

/** Narrow screens get one view at a time, switched from a bar at the bottom. */
export const MOBILE_QUERY = '(max-width: 48em)';

let booted = false;
async function boot() {
  if (booted) return; booted = true;
  const url = new URL(location.href); const qt = url.searchParams.get('token');
  if (qt) { localStorage.setItem('daw-token', qt); url.searchParams.delete('token'); history.replaceState(null, '', url.pathname + url.search + url.hash); }
  const token = localStorage.getItem('daw-token') || '';
  set({ token });
  if (!token) { set({ login: '' }); return; }
  try {
    set({ registry: await api<Registry>('/api/devices') });
    await fetchProject();
  } catch (e) { if (!(e instanceof NotAuthorised)) toast(errMsg(e), 'err', 0); return; }
  const p = get().project!;
  const w = Math.max(200, window.innerWidth - get().headerW - (get().commentsOpen ? 320 : 40));
  set((s) => ({ view: { ...s.view, ppb: Math.max(6, Math.min(40, (w - 30) / (songEnd(p) / PPQ))) } }));
  connect();
  const frame = (now: number) => {
    runFrame(now);
    for (const m of Object.values(live.meters)) { m[0] *= 0.86; m[1] *= 0.86; }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

export function App() {
  const mobile = useMediaQuery(MOBILE_QUERY) ?? false;
  const ready = useDaw((s) => !!s.project);
  const login = useDaw((s) => s.login);
  useEffect(() => { boot(); }, []);
  useEffect(() => { set({ mobile, headerW: mobile ? 132 : 250 }); }, [mobile]);
  useShortcuts();

  if (login !== null) return <Login message={login} />;
  if (!ready) return <Center h="100dvh"><Loader color="accent" type="bars" size="sm" /></Center>;

  return (
    <Box className="app" data-mobile={mobile || undefined}>
      <Header mobile={mobile} />
      {mobile ? (
        <Box className="work">
          <Box className="main">
            <MobileBody />
          </Box>
          <CommentsDrawer />
        </Box>
      ) : (
        <Box className="work">
          <Splitter orientation="vertical" className="main" lineSize={1} handleColor="dark.4">
            <Splitter.Pane defaultSize={52} min="120px"><Arrangement /></Splitter.Pane>
            <Splitter.Pane defaultSize={48} min="160px"><Panels /></Splitter.Pane>
          </Splitter>
          <CommentsSide />
        </Box>
      )}
      {mobile && <MobileNav />}
      <CommentModal />
      <Palette />
      <ContextMenuHost />
    </Box>
  );
}

function MobileBody() {
  const view = useDaw((s) => s.mobileView);
  return view === 'arrange' ? <Arrangement /> : <Panels />;
}
