// One place for the gestures and shortcuts, instead of instructions printed under every view.
import { Kbd, SimpleGrid, Stack, Table, Text } from '@mantine/core';
import { modals } from '@mantine/modals';

const SECTIONS: [string, [string, string][]][] = [
  ['Transport', [['Space', 'Play / pause'], ['Home', 'Back to the start'], ['R', 'Record'], ['Ruler', 'Click to place the playhead, drag to loop, double-click to clear']]],
  ['Editing', [['Ctrl Z / Ctrl ⇧ Z', 'Undo / redo'], ['Ctrl C · X · V', 'Copy, cut, paste a clip'], ['Ctrl D', 'Duplicate a clip'], ['S · 0 · Del', 'Split, mute, delete a clip'], ['Ctrl S', 'Split off the grid, exactly at the playhead'], ['Ctrl K', 'All actions, or paste a JSON command']]],
  ['Arrangement', [['Double-click', 'New clip on a lane; open a clip'], ['Drag', 'Move a clip; its edges resize and trim'], ['⇧ + click', 'Select several clips: move, mute, delete together'], ['Ctrl / ⌘ + drag', 'Fine steps, off the grid'], ['Ctrl / ⌘ + click', 'On the ruler: place the playhead off the grid'], ['⌘ + wheel', 'Slide the audio inside a selected audio clip'], ['Ctrl + wheel', 'Zoom'], ['⇧ + wheel', 'Scroll']]],
  ['Piano roll', [['Click', 'Add a note; drag to move, right edge to resize'], ['Right-click', 'Delete a note'], ['⇧ + drag', 'Select notes'], ['Wheel', 'Velocity'], ['Alt + drag', 'Off the grid']]],
  ['Controls', [['Drag', 'Knobs up and down, sends sideways'], ['⇧ + drag', 'Fine steps'], ['Double-click', 'Reset'], ['Right-click', 'Automate, type a value, comment']]],
  ['Touch', [['Tap', 'Select; add a note or point'], ['Drag', 'Move what is selected, else scroll'], ['Pinch', 'Zoom'], ['Double-tap', 'New clip, open a clip'], ['Press & hold', 'The menu']]],
];

function Section({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <Stack gap={6}>
      <Text className="label">{title}</Text>
      <Table verticalSpacing={5} horizontalSpacing={0} withRowBorders={false}>
        <Table.Tbody>
          {rows.map(([k, v]) => (
            <Table.Tr key={k}>
              <Table.Td w={150} style={{ verticalAlign: 'top' }}>{k.length > 12 && !k.includes('Ctrl') ? <Text size="xs" c="dimmed">{k}</Text> : <Kbd>{k}</Kbd>}</Table.Td>
              <Table.Td><Text size="sm">{v}</Text></Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Stack>
  );
}

export function openHelp() {
  modals.open({
    title: <Text fw={600}>Gestures & shortcuts</Text>, size: 860,
    children: <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xl" verticalSpacing="lg">{SECTIONS.map(([t, r]) => <Section key={t} title={t} rows={r} />)}</SimpleGrid>,
  });
}
