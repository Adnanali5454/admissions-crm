'use client';

import { useState } from 'react';

export interface StageOpt { id: string; name: string; noteRequired?: boolean; followUpRequired?: boolean }
export interface SubStageOpt { id: string; stageId: string; name: string; suppressesContact?: boolean }

/**
 * Stage and sub-stage as one control: the sub-stage list only ever holds the chosen stage's own sub-stages,
 * and changing the stage clears a sub-stage that no longer belongs to it. The server refuses a mismatched
 * pair as well (changeStage), because automations and imports do not go through this form.
 */
export function StagePicker({ stages, subStages, defaultStageId, defaultSubStageId, stageName = 'stageId', subStageName = 'subStageId' }: {
  stages: StageOpt[]; subStages: SubStageOpt[]; defaultStageId?: string | null; defaultSubStageId?: string | null;
  stageName?: string; subStageName?: string;
}) {
  const [stageId, setStageId] = useState(defaultStageId ?? stages[0]?.id ?? '');
  const own = subStages.filter((x) => x.stageId === stageId);
  const [subId, setSubId] = useState(own.some((x) => x.id === defaultSubStageId) ? (defaultSubStageId as string) : '');
  return (
    <>
      <label style={{ flex: 1 }}>Stage
        <select name={stageName} value={stageId} required
          onChange={(e) => {
            const next = e.target.value;
            setStageId(next);
            if (!subStages.some((x) => x.stageId === next && x.id === subId)) setSubId('');
          }}>
          {stages.map((st) => (
            <option key={st.id} value={st.id}>
              {st.name}{st.noteRequired ? ' — note required' : ''}{st.followUpRequired ? ' — follow-up required' : ''}
            </option>
          ))}
        </select>
      </label>
      <label style={{ flex: 1 }}>Sub-stage
        <select name={subStageName} value={subId} onChange={(e) => setSubId(e.target.value)} aria-label="Sub-stage">
          <option value="">{own.length ? '— none —' : '— none for this stage —'}</option>
          {own.map((ss) => (
            <option key={ss.id} value={ss.id}>{ss.name}{ss.suppressesContact ? ' (stops contact)' : ''}</option>
          ))}
        </select>
      </label>
    </>
  );
}
