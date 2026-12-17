import { Badge } from '@mantine/core';
import { useDaw } from '../state/store';
import { actorKind } from '../state/actions';

/** Who did something: you, another contributor (blue), or an agent (purple). */
export function ActorBadge({ actor, title }: { actor: string; title?: string }) {
  useDaw((s) => s.members); useDaw((s) => s.me);
  const kind = actorKind(actor);
  return <Badge size="xs" variant="light" color={kind === 'agent' ? 'grape' : 'cyan'} title={title || actor}>{kind === 'me' ? 'you' : actor}</Badge>;
}
