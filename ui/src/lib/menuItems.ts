import type { MenuItem } from './menu';
import { cmd, openAutomation, track } from '../state/actions';

/** Menu entries every automatable control shares: open its lane, and delete the lane if there is one. */
export function autoItems(trackId: string, target: string, label = ''): MenuItem[] {
  const has = !!track(trackId)?.automation.some((l) => l.target === target);
  const items: MenuItem[] = [{ label: 'Open automation' + label, hint: has ? '●' : '', title: has ? 'This control has an automation lane' : 'Show this control in the Automation tab, ready to draw', run: () => openAutomation(trackId, target) }];
  if (has) items.push({ label: 'Delete automation' + label, run: () => cmd({ cmd: 'clear_automation', track: trackId, target }) });
  return items;
}
export const noAuto = (why: string): MenuItem => ({ label: 'Open automation', disabled: true, hint: 'n/a', title: why, run: () => {} });
