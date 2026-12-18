// The Clip tab: the piano roll for a note clip, the settings panel for an audio clip.
import { findClip } from '../../state/actions';
import { useDaw } from '../../state/store';
import { AudioClipPanel } from './AudioClipPanel';
import { PianoRoll } from './PianoRoll';
import './roll.css';

export function ClipEditor() {
  const clipId = useDaw((s) => s.sel.clip);
  useDaw((s) => s.project); // re-render when the clip changes
  const [, clip] = findClip(clipId);
  if (!clip) return <div className="clip-empty">Select a clip to edit its notes. Double-click (or double-tap) an empty spot on an instrument lane to create one.</div>;
  if (clip.audio) return <AudioClipPanel clip={clip} />;
  return <PianoRoll />;
}
