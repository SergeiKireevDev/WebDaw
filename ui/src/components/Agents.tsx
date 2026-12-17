import { useEffect, useState } from 'react';
import { Anchor, Code, ScrollArea, Stack, Text, Title, CopyButton, ActionIcon, Tooltip, Box } from '@mantine/core';
import { IconCheck, IconCopy } from '@tabler/icons-react';
import { useDaw } from '../state/store';
import { getAgentToken } from '../state/session';
import { errMsg } from '../lib/ui';
import { API_DOCS_URL } from './Logo';
import { AgentTokenField } from './projects/ContributorsModal';

function Snip({ children }: { children: string }) {
  return (
    <Box pos="relative">
      <Code block style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', paddingRight: 40 }}>{children}</Code>
      <CopyButton value={children}>{({ copied, copy }) => (
        <Tooltip label={copied ? 'Copied' : 'Copy'}><ActionIcon size="sm" variant="subtle" color={copied ? 'green' : 'gray'} onClick={copy} style={{ position: 'absolute', top: 6, right: 6 }} aria-label="Copy">{copied ? <IconCheck size={14} /> : <IconCopy size={14} />}</ActionIcon></Tooltip>
      )}</CopyButton>
    </Box>
  );
}

/** How to connect an agent to this project, with its own token and URLs. */
export function Agents() {
  const pid = useDaw((s) => s.pid)!;
  const owner = useDaw((s) => s.info?.role === 'owner');
  const [token, setToken] = useState('<agent token>');
  const [err, setErr] = useState('');
  useEffect(() => { getAgentToken(pid).then((t) => setToken(t.token)).catch((e) => setErr(errMsg(e))); }, [pid]);
  const o = location.origin, api = `${o}/api/projects/${pid}`;
  return (
    <ScrollArea style={{ flex: 1 }}>
      <Stack p="md" gap="sm" maw={900}>
        <Text size="sm">Agents work on this project with its agent token, through the same commands the interface uses. Their edits appear here live, labelled with their name, and can be undone from the History tab.</Text>
        {err ? <Text size="sm" c="red">{err}</Text> : <AgentTokenField pid={pid} owner={owner} />}
        <Title order={5}>Claude Code (MCP over HTTP)</Title>
        <Snip>{`claude mcp add --transport http web-daw "${o}/mcp/${pid}?actor=claude" --header "Authorization: Bearer ${token}"`}</Snip>
        <Title order={5}>Any MCP client (stdio bridge)</Title>
        <Snip>{`daw mcp --url ${o} --project ${pid} --token ${token} --actor my-agent`}</Snip>
        <Title order={5}>Plain HTTP</Title>
        <Snip>{`curl -s ${api}/tool/get_project -X POST -H "Authorization: Bearer ${token}" -d '{}'
curl -s ${api}/tool/apply -X POST -H "Authorization: Bearer ${token}" \\
  -d '{"actor":"my-agent","commands":[{"cmd":"add_track","name":"Lead","preset":"supersaw_lead"}]}'`}</Snip>
        <Text size="sm">Reference: <Anchor href={API_DOCS_URL} target="_blank" rel="noopener" c="cyan.3">API reference</Anchor> · <Anchor href="/llms.txt" target="_blank" c="cyan.3">/llms.txt</Anchor> · <Anchor href="/openapi.json" target="_blank" c="cyan.3">/openapi.json</Anchor>. Tools: get_project, read, describe, apply, undo, redo, transport, render, analyze, screenshot.</Text>
      </Stack>
    </ScrollArea>
  );
}
