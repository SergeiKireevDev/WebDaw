import { useCallback, useEffect, useState } from 'react';
import { ActionIcon, Avatar, Badge, Button, CopyButton, Divider, Group, Modal, NativeSelect, PasswordInput, Stack, Text, TextInput, Tooltip } from '@mantine/core';
import { IconCheck, IconCopy, IconRefresh, IconX } from '@tabler/icons-react';
import { navigate } from 'wouter/use-browser-location';
import type { Member, Role } from '../../api/client';
import { get, set, useDaw } from '../../state/store';
import { addMember, getAgentToken, getProjectInfo, listMembers, myMember, removeMember, rotateAgentToken, setMemberRole } from '../../state/session';
import { confirm, errMsg, toast } from '../../lib/ui';
import { initials } from '../account/UserMenu';

function Row({ m, owner, self, onRole, onRemove }: { m: Member; owner: boolean; self: boolean; onRole: (r: Role) => void; onRemove: () => void }) {
  return (
    <Group gap={10} wrap="nowrap" className="mrow">
      <Avatar size={32} radius="xl" src={m.picture || undefined} color={m.pending ? 'gray' : 'accent'}>{initials(m.name, m.email)}</Avatar>
      <div style={{ flex: 1, minWidth: 0 }}>
        <Text size="sm" fw={500} truncate>{m.name || m.email}{self && <Text span size="xs" c="dimmed"> (you)</Text>}</Text>
        <Text size="xs" c="dimmed" truncate>{m.pending ? `Invited · ${m.email}` : m.email}</Text>
      </div>
      {owner && !self
        ? <NativeSelect size="xs" w={100} aria-label={`Role of ${m.email}`} value={m.role} data={[{ value: 'editor', label: 'Editor' }, { value: 'owner', label: 'Owner' }]} onChange={(e) => onRole(e.currentTarget.value as Role)} />
        : <Badge size="sm" variant="light" color={m.role === 'owner' ? 'accent' : 'cyan'}>{m.role}</Badge>}
      {owner && !self && (
        <Tooltip label={m.pending ? 'Cancel the invitation' : 'Remove from the project'}>
          <ActionIcon size={28} onClick={onRemove} aria-label={m.pending ? `Cancel the invitation of ${m.email}` : `Remove ${m.email}`}><IconX size={15} /></ActionIcon>
        </Tooltip>
      )}
    </Group>
  );
}

/** The agent token of a project, to copy (and rotate, for the owner). */
export function AgentTokenField({ pid, owner }: { pid: string; owner: boolean }) {
  const [token, setToken] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { getAgentToken(pid).then((t) => setToken(t.token)).catch((e) => setErr(errMsg(e))); }, [pid]);
  const rotate = async () => {
    if (!(await confirm('Replace the agent token', 'Agents using the current token will stop working until they are given the new one.', 'Replace', true))) return;
    try { setToken((await rotateAgentToken(pid)).token); toast('The agent token was replaced.'); } catch (e) { toast(errMsg(e), 'err'); }
  };
  if (err) return <Text size="sm" c="red">{err}</Text>;
  return (
    <Group gap={6} wrap="nowrap" align="flex-end">
      <PasswordInput readOnly value={token} label="Agent token" description="Agents use it to work on this project (Agents tab)." style={{ flex: 1 }} aria-label="Agent token" />
      <CopyButton value={token}>{({ copied, copy }) => (
        <Tooltip label={copied ? 'Copied' : 'Copy'}><ActionIcon size={36} variant="default" onClick={copy} aria-label="Copy the agent token">{copied ? <IconCheck size={16} /> : <IconCopy size={16} />}</ActionIcon></Tooltip>
      )}</CopyButton>
      {owner && <Tooltip label="Replace the token"><ActionIcon size={36} variant="default" onClick={rotate} aria-label="Replace the agent token"><IconRefresh size={16} /></ActionIcon></Tooltip>}
    </Group>
  );
}

/** Who works on a project: the owner manages contributors and invitations; editors can leave. */
export function ContributorsModal({ pid, onChanged }: { pid: string; onChanged?: () => void }) {
  const mobile = useDaw((s) => s.mobile);
  const editorMembers = useDaw((s) => (s.pid === pid ? s.members : null));
  const [members, setMembers] = useState<Member[] | null>(editorMembers);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('editor');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const me = useDaw((s) => s.me);
  const reload = useCallback(() => listMembers(pid).then((m) => { setMembers(m); setErr(''); }).catch((e) => setErr(errMsg(e))), [pid]);
  useEffect(() => { reload(); getProjectInfo(pid).then((i) => setName(i.name)).catch(() => {}); }, [pid, reload]);
  const mine = members ? myMember(members) : undefined;
  const owner = mine?.role === 'owner';
  const close = () => set({ sharing: null });
  const changed = async () => { await reload(); onChanged?.(); if (get().pid === pid) getProjectInfo(pid).then((info) => set({ info })).catch(() => {}); };

  const add = async () => {
    const e = email.trim(); if (!e) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) { setErr('That does not look like an email address.'); return; }
    setBusy(true); setErr('');
    try {
      const m = await addMember(pid, e, role);
      setEmail('');
      toast(m.pending ? `Invited ${e}: they join when they first sign in.` : `${m.name || e} can now work on this project.`);
      await changed();
    } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
  };
  const setRoleOf = async (m: Member, r: Role) => {
    if (r === m.role) return;
    if (r === 'owner' && !(await confirm('Hand the project over', `Make ${m.name || m.email} the owner? You become an editor and can no longer manage contributors or delete the project.`, 'Make owner', true))) { await reload(); return; }
    try { await setMemberRole(pid, m.id, r); await changed(); } catch (x) { toast(errMsg(x), 'err'); await reload(); }
  };
  const remove = async (m: Member) => {
    if (!m.pending && !(await confirm('Remove contributor', `Remove ${m.name || m.email} from “${name}”?`, 'Remove', true))) return;
    try { await removeMember(pid, m.id); await changed(); } catch (x) { toast(errMsg(x), 'err'); }
  };
  const leave = async () => {
    if (!me || !(await confirm('Leave project', `Leave “${name}”?`, 'Leave', true))) return;
    try { await removeMember(pid, me.id); close(); onChanged?.(); toast(`You left “${name}”.`); if (get().pid === pid) navigate('/'); } catch (x) { toast(errMsg(x), 'err'); }
  };

  return (
    <Modal opened onClose={close} title={name ? `Contributors · ${name}` : 'Contributors'} size="lg" fullScreen={mobile}>
      <Stack gap="md">
        {owner && (
          <form onSubmit={(e) => { e.preventDefault(); add(); }}>
            <Group gap={8} align="flex-end" wrap="nowrap">
              <TextInput label="Add by email" placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.currentTarget.value)} style={{ flex: 1 }} inputMode="email" autoComplete="email" data-autofocus />
              <NativeSelect label="Role" w={110} value={role} onChange={(e) => setRole(e.currentTarget.value as Role)} data={[{ value: 'editor', label: 'Editor' }, { value: 'owner', label: 'Owner' }]} aria-label="Role for the new contributor" />
              <Button type="submit" color="accent" loading={busy} disabled={!email.trim()}>Add</Button>
            </Group>
          </form>
        )}
        {err && <Text size="sm" c="red">{err}</Text>}
        <Stack gap={4}>
          {(members || []).map((m) => <Row key={m.id} m={m} owner={owner} self={!m.pending && m.id === me?.id} onRole={(r) => setRoleOf(m, r)} onRemove={() => remove(m)} />)}
          {members && !owner && <Text size="xs" c="dimmed" mt={4}>Only the owner can add or remove contributors.</Text>}
        </Stack>
        {members && mine && <><Divider /><AgentTokenField pid={pid} owner={owner} /></>}
        {members && mine && !owner && <Group justify="flex-end"><Button variant="subtle" color="red" onClick={leave}>Leave project</Button></Group>}
      </Stack>
    </Modal>
  );
}
