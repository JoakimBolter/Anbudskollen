'use client';

import { useId } from 'react';
import { CATEGORIES, normalizeCompetenceAreas } from '@/lib/format';

type Props = { selected: string[]; onChange: (selected: string[]) => void };

export function CompetencePicker({ selected, onChange }: Props) {
  const helpId = useId();
  const areas = normalizeCompetenceAreas(selected);
  const all = areas.includes('72');

  function toggle(id: string, checked: boolean) {
    if (id === '72') { onChange(['72']); return; }
    const specific = areas.filter(area => area !== '72');
    onChange(normalizeCompetenceAreas(checked ? [...specific, id] : specific.filter(area => area !== id)));
  }

  return <fieldset className="competence-picker" aria-describedby={helpId}>
    <legend>Kompetensområden</legend>
    <div className="competence-picker-heading">
      <span className="competence-selection-summary" aria-live="polite">
        {all ? 'Alla IT-tjänster är valda' : `${areas.length} ${areas.length === 1 ? 'område valt' : 'områden valda'}`}
      </span>
      {!all && <button className="text-button" type="button" onClick={() => onChange(['72'])}>Återställ till alla</button>}
    </div>
    <div className="competence-grid">
      {CATEGORIES.map(([id, label]) => <label key={id} className={`competence-option${areas.includes(id) ? ' is-selected' : ''}${id === '72' ? ' all-areas' : ''}`}>
        <input type="checkbox" checked={areas.includes(id)} onChange={event => toggle(id, event.target.checked)} />
        <span><strong>{label}</strong><small>CPV {id}</small></span>
      </label>)}
    </div>
    <p id={helpId} className="competence-help">En annons matchar om minst ett valt område stämmer. Specifika områdesval räknas tillsammans som ett kriterium. ”Alla IT-tjänster” avgränsar inte profilmatchningen.</p>
  </fieldset>;
}

export default CompetencePicker;
