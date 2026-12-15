import { Anchor, Code, ScrollArea, Stack, Text, Title, CopyButton, ActionIcon, Tooltip, Box } from '@mantine/core';
import { IconCheck, IconCopy } from '@tabler/icons-react';
import { useDaw } from '../state/store';

function Snip({ children }: { children: string }) {
  return (
    <Box pos="relative">
      <Code block style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', paddingRight: 40 }}>{children}</Code>
      <CopyButton value={children}>{({ copied, copy }) => (
        <Tooltip label={copied ? 'Copied' : 'Copy'}><ActionIcon size="sm" variant="subtle" color={copied ? 'green' : 'gray'} onClick={copy} style={{ position: 'absolute', top: 6, right: 6 }}>{copied ? <IconCheck size={14} /> : <IconCopy size={14} />}</ActionIcon></Tooltip>
      )}</CopyButton>
    </Box>
  );
}

/** How to connect an agent to this project. */
export function Agents() {
  const token = useDaw((s) => s.token); const o = location.origin;
  return (
    <ScrollArea style={{ flex: 1 }}>
      <Stack p="md" gap="sm" maw={900}>
        <Text size="sm">Agents drive this project with the same commands the interface uses. Their edits appear here live, labelled with their name, and can be undone from the History tab.</Text>
        <Title order={5}>Claude Code (MCP over HTTP)</Title>
        <Snip>{`claude mcp add --transport http web-daw "${o}/mcp?actor=claude" --header "Authorization: Bearer ${token}"`}</Snip>
        <Title order={5}>Any MCP client (stdio bridge)</Title>
        <Snip>{`daw mcp --url ${o} --token ${token} --actor my-agent`}</Snip>
        <Title order={5}>Plain HTTP</Title>
        <Snip>{`curl -s ${o}/api/tool/get_project -X POST -H "Authorization: Bearer ${token}" -d '{}'
curl -s ${o}/api/tool/apply -X POST -H "Authorization: Bearer ${token}" \\
  -d '{"actor":"my-agent","commands":[{"cmd":"add_track","name":"Lead","preset":"supersaw_lead"}]}'`}</Snip>
        <Text size="sm">Reference for agents: <Anchor href="llms.txt" target="_blank" c="cyan.3">/llms.txt</Anchor> · <Anchor href="openapi.json" target="_blank" c="cyan.3">/openapi.json</Anchor>. Tools: get_project, read, describe, apply, undo, redo, transport, render, analyze, screenshot.</Text>
      </Stack>
    </ScrollArea>
  );
}
