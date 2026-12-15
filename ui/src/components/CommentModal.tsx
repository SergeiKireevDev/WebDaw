import { useEffect, useState } from 'react';
import { Button, Group, Modal, Text, TextInput, Textarea } from '@mantine/core';
import { createElement as h, Fragment } from 'react';
import { set, useDaw } from '../state/store';
import { api, fetchComments, hookHost } from '../state/actions';
import { errMsg, toast } from '../lib/ui';

/** Writing a comment. It goes to the webhook; the address may carry a secret, so only its host is
 *  shown until it is being edited. With no webhook set yet the dialog asks for one. */
export function CommentModal() {
  const composing = useDaw((s) => s.composing), mobile = useDaw((s) => s.mobile);
  const [text, setText] = useState('');
  const [hook, setHook] = useState<string | null>(null);
  const [editHook, setEditHook] = useState(false);
  const [url, setUrl] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!composing) return;
    setText(''); setErr(''); setBusy(false); setEditHook(false);
    api<{ url: string | null }>('/api/webhook').then((d) => { setHook(d.url); setUrl(d.url || ''); }).catch((e) => setErr(errMsg(e)));
  }, [composing]);

  const close = () => set({ composing: null });
  const send = async () => {
    if (!composing) return;
    const t = text.trim(); if (!t) return;
    setBusy(true); setErr('');
    try {
      let target = hook;
      if (!hook || editHook) {
        const u = url.trim(); if (!u) throw new Error('Enter the webhook address the comment should be sent to.');
        if (u !== hook) { target = (await api<{ url: string }>('/api/webhook', { url: u })).url; setHook(target); setEditHook(false); }
      }
      await api('/api/comment', { text: t, target: composing.target, context: composing.context, source: location.origin });
      close(); toast(h(Fragment, null, 'Comment sent to ', h('b', null, hookHost(target || '')), '.'), '', 3000);
      fetchComments();
    } catch (e) { setErr(errMsg(e)); setBusy(false); } // the text stays, to send again
  };

  return (
    <Modal opened={!!composing} onClose={close} title="Comment" fullScreen={mobile} size="lg"
      closeOnClickOutside={!text.trim()}>
      <Text size="sm" c="dimmed" mb="sm">{composing?.target.label}</Text>
      <Textarea data-autofocus autosize minRows={4} maxRows={12} maxLength={4000} placeholder="What do you want to say about this?" value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }} />
      {hook && !editHook
        ? <Group gap={6} mt="sm"><Text size="sm" c="dimmed">Goes to the webhook at <b>{hookHost(hook)}</b></Text><Button size="compact-xs" variant="default" onClick={() => setEditHook(true)}>Change…</Button></Group>
        : <TextInput mt="sm" type="url" label={hook ? 'Webhook address' : 'No webhook is set yet. Address to send comments to:'} placeholder="https://example.com/hook" value={url} onChange={(e) => setUrl(e.currentTarget.value)} spellCheck={false} />}
      {err && <Text size="sm" c="red" mt="sm">{err}</Text>}
      <Group mt="md" justify="space-between">
        {!mobile && <Text size="xs" c="dimmed">Ctrl+Enter sends · Esc cancels</Text>}
        <Group gap="xs" ml="auto"><Button variant="default" onClick={close}>Cancel</Button><Button onClick={send} loading={busy} disabled={!text.trim()}>Send</Button></Group>
      </Group>
    </Modal>
  );
}
