import { useState } from 'react';
import { Button, Center, Code, Paper, PasswordInput, Stack, Text, Title } from '@mantine/core';

/** `reload` restarts the app once the token is stored (replaceable in tests). */
export function Login({ message, reload = () => location.reload() }: { message: string; reload?: () => void }) {
  const [v, setV] = useState('');
  const go = () => { const t = v.trim(); if (t) { localStorage.setItem('daw-token', t); reload(); } };
  return (
    <Center h="100dvh" p="md">
      <Paper withBorder p="xl" radius="md" maw={420} w="100%" bg="var(--bg2)">
        <form onSubmit={(e) => { e.preventDefault(); go(); }}>
          <Stack>
            <Title order={3}>Access token</Title>
            <Text size="sm" c="dimmed">The token is printed when the server starts and stored in the project's <Code>.token</Code> file.</Text>
            <PasswordInput data-autofocus placeholder="Paste the token" value={v} onChange={(e) => setV(e.currentTarget.value)} autoComplete="off" />
            <Button type="submit">Connect</Button>
            {message && <Text size="sm" c="red">{message}</Text>}
          </Stack>
        </form>
      </Paper>
    </Center>
  );
}
