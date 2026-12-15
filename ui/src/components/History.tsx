import { useEffect, useState } from 'react';
import { Badge, Button, Group, ScrollArea, Table, Text } from '@mantine/core';
import type { HistoryEntry } from '../lib/types';
import { useDaw } from '../state/store';
import { api, redo, undo } from '../state/actions';
import { errMsg } from '../lib/ui';

/** The project's change history, newest first, with who made each change. */
export function History() {
  const rev = useDaw((s) => s.project?.revision);
  const [d, setD] = useState<{ history: HistoryEntry[]; can_undo: boolean; can_redo: boolean } | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api('/api/history').then(setD).catch((e) => setErr(errMsg(e))); }, [rev]);
  if (err) return <Text p="md" c="red">{err}</Text>;
  if (!d) return null;
  const rows = [...d.history].reverse().slice(0, 150);
  return (
    <ScrollArea style={{ flex: 1 }} p="sm">
      <Group gap="xs" mb="sm">
        <Button size="xs" variant="default" disabled={!d.can_undo} onClick={() => undo(false)}>Undo my last change</Button>
        <Button size="xs" variant="default" disabled={!d.can_undo} onClick={() => undo(true)}>Undo latest change by anyone</Button>
        <Button size="xs" variant="default" disabled={!d.can_redo} onClick={redo}>Redo</Button>
      </Group>
      {rows.length ? (
        <Table verticalSpacing={4} horizontalSpacing="xs" striped={false} highlightOnHover>
          <Table.Tbody>
            {rows.map((h) => (
              <Table.Tr key={h.revision}>
                <Table.Td w={60}><Text size="xs" c="dimmed" className="mono">#{h.revision}</Text></Table.Td>
                <Table.Td w={1}><Badge size="xs" variant="light" color={h.actor === 'human' ? 'cyan' : 'grape'}>{h.actor}</Badge></Table.Td>
                <Table.Td><Text size="sm">{h.label}</Text></Table.Td>
                <Table.Td w={90}><Text size="xs" c="dimmed">{new Date(h.time * 1000).toLocaleTimeString()}</Text></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      ) : <Text size="sm" c="dimmed">No changes yet in this session.</Text>}
    </ScrollArea>
  );
}
