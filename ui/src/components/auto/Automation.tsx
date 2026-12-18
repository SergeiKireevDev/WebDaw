// The Automation tab: every lane of the song ('all'), or one lane of the selected track ('edit').
import { useDaw } from '../../state/store';
import { AutoEditor } from './AutoEditor';
import { Lanes } from './Lanes';
import './auto.css';

export function Automation() {
  const view = useDaw((s) => s.autoView);
  return view === 'edit' ? <AutoEditor /> : <Lanes />;
}
