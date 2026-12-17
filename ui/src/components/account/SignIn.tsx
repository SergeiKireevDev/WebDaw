import { useEffect, useState } from 'react';
import { Alert, Anchor, Button, Paper, Stack, Text, Title } from '@mantine/core';
import { IconBrandGoogleFilled, IconInfoCircle } from '@tabler/icons-react';
import { useSearch } from 'wouter';
import { useDaw } from '../../state/store';
import { googleLoginUrl } from '../../state/session';
import { API_DOCS_URL, Logo } from '../Logo';
import { ThemeToggle } from '../ThemeToggle';
import '../shell.css';

/** Where to go after signing in: a path on this server only. */
export function safeNext(raw: string | null) {
  return raw && raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/login') ? raw : '/';
}

/** What a failed Google sign-in reason means, for people. */
export function authErrorText(reason: string) {
  switch (reason) {
    case 'cancelled': case 'access_denied': return 'You cancelled signing in with Google.';
    case 'state': return 'The sign-in took too long or was started in another tab. Please try again.';
    case 'code': return 'Google did not confirm the sign-in. Please try again.';
    case 'unverified': return 'Your Google account’s email address is not verified yet.';
    default: return `Signing in did not complete (${reason}). Please try again.`;
  }
}

export function SignIn() {
  const config = useDaw((s) => s.authConfig);
  const search = useSearch();
  const params = new URLSearchParams(search);
  const next = safeNext(params.get('next'));
  // shown once, then taken out of the address so a reload does not repeat it
  const [failed] = useState(() => params.get('error'));
  useEffect(() => {
    if (!failed) return;
    const q = new URLSearchParams(location.search); q.delete('error');
    history.replaceState(history.state, '', location.pathname + (q.toString() ? `?${q}` : ''));
  }, [failed]);
  return (
    <div className="signin">
      <div className="signin-theme"><ThemeToggle compact /></div>
      <Paper className="signin-card" withBorder radius="lg" p="xl">
        <Stack gap="lg">
          <Stack gap={10} align="center">
            <Logo size={52} />
            <Title order={2} fw={700} ta="center">Web DAW</Title>
            <Text c="dimmed" ta="center" size="sm" maw={320}>Make music together in the browser — with your collaborators, and with agents.</Text>
          </Stack>
          {failed && <Alert color="red" variant="light" icon={<IconInfoCircle size={16} />}>{authErrorText(failed)}</Alert>}
          {config?.google && (
            <Button component="a" href={googleLoginUrl(next)} size="md" variant="default" leftSection={<IconBrandGoogleFilled size={18} />} fullWidth>Continue with Google</Button>
          )}
          {config && !config.google && (
            <Alert color="yellow" variant="light" icon={<IconInfoCircle size={16} />} title="Sign-in is not configured on this server">
              Whoever runs this server needs to give it a Google OAuth client (<code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code>).
            </Alert>
          )}
        </Stack>
      </Paper>
      <Text size="xs" c="dimmed" className="signin-foot">
        <Anchor href={API_DOCS_URL} target="_blank" rel="noopener" size="xs" c="dimmed">API reference</Anchor> · <Anchor href="/llms.txt" target="_blank" size="xs" c="dimmed">For agents</Anchor>
      </Text>
    </div>
  );
}
