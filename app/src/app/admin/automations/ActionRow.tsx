import type { ReactElement } from 'react';
import { ACTION_SPECS, MINUTES_TO_MS, type ConfigField } from '@/lib/automation/catalogue';
import type { ActionType } from '@/lib/automation/engine';

export interface BuilderOptions {
  members: { id: string; label: string; paused: boolean }[];
  stages: { id: string; label: string }[];
  subStages: { id: string; label: string }[];
  fields: { id: string; label: string }[];
  templates: { id: string; label: string; channel: string }[];
  integrations: { id: string; label: string }[];
  /** Every id a condition can hold, mapped to the name a person would recognise. */
  names?: Record<string, string>;
}

/**
 * One step of a rule, rendered from the action catalogue.
 *
 * The inputs are named `a.<actionId>.<key>`, which is what lets the whole builder be
 * an ordinary form: no client-side state, no drag-and-drop to go wrong, and the same
 * catalogue that renders a field is the one that validates it on save. A step whose
 * type the engine does not know cannot be rendered, so it cannot be saved.
 */
export function ActionRow({ action, index, options }: {
  action: { id: string; type: ActionType; config: Record<string, unknown> };
  index: number;
  options: BuilderOptions;
}) {
  const spec = ACTION_SPECS[action.type];
  if (!spec) {
    return (
      <div className="step">
        <div className="step-head">
          <span className="step-n">{index + 1}</span>
          <strong className="danger">Unknown action &ldquo;{action.type}&rdquo;</strong>
        </div>
        <p className="muted">
          This step names something the engine cannot run. Remove it, or it will be skipped
          every time this rule fires.
        </p>
        <label className="inline">
          <input type="checkbox" name={`a.${action.id}.remove`} /> <span>Remove this step</span>
        </label>
      </div>
    );
  }

  return (
    <div className="step">
      <input type="hidden" name="actionId" value={action.id} />
      <input type="hidden" name={`a.${action.id}.type`} value={action.type} />
      <div className="step-head">
        <span className="step-n">{index + 1}</span>
        <strong>{spec.label}</strong>
        <span className="pill">{spec.group}</span>
        <label className="inline step-rm">
          <input type="checkbox" name={`a.${action.id}.remove`} /> <span>Remove</span>
        </label>
      </div>
      <p className="step-blurb">{spec.blurb}</p>
      {action.type === 'branch' ? <BranchSummary config={action.config} options={options} /> : null}
      {spec.fields.length ? (
        <div className="step-fields">
          {spec.fields.map((f) => (
            <Control key={f.key} field={f} action={action} options={options} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Control({ field, action, options }: {
  field: ConfigField;
  action: { id: string; config: Record<string, unknown> };
  options: BuilderOptions;
}): ReactElement {
  const name = `a.${action.id}.${field.key}`;
  const raw = action.config[field.key];
  const value = raw === undefined || raw === null ? '' : String(raw);

  const pick = (list: { id: string; label: string }[], current: string) => (
    <select name={name} defaultValue={current} required={field.required}>
      <option value="">— choose —</option>
      {list.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      {/* The stored value is always in the list, so a step written before something was
          renamed still shows what it points at rather than silently reading as blank. */}
      {current && !list.some((o) => o.id === current)
        ? <option value={current}>{current} (no longer available)</option> : null}
    </select>
  );

  const body = (() => {
    switch (field.kind) {
      case 'member':
        return pick(options.members.map((m) => ({
          id: m.id, label: m.paused ? `${m.label} (assignment paused)` : m.label,
        })), value);
      case 'member_pool': {
        const picked = new Set((Array.isArray(action.config.pool) ? action.config.pool : []).map(String));
        return (
          <span className="poolbox">
            {options.members.map((m) => (
              <label key={m.id} className="inline">
                <input type="checkbox" name={name} value={m.id} defaultChecked={picked.has(m.id)} />
                <span>{m.label}{m.paused ? ' (paused)' : ''}</span>
              </label>
            ))}
          </span>
        );
      }
      case 'stage': return pick(options.stages, value);
      case 'sub_stage': return pick(options.subStages, value);
      case 'field': return pick(options.fields, value);
      case 'integration': return pick(options.integrations, value);
      case 'template':
        return pick(options.templates.filter((t) => !field.channel || t.channel === field.channel), value);
      case 'textarea':
        return <textarea name={name} rows={3} defaultValue={value} required={field.required} />;
      case 'url':
        return <input type="url" name={name} defaultValue={value} required={field.required}
          placeholder={field.placeholder} />;
      case 'hours':
        return (
          <span className="inline">
            <input type="number" name={name} min={0} step={1} style={{ width: 90 }}
              defaultValue={value || '24'} required={field.required} />
            <span className="muted">hours</span>
          </span>
        );
      case 'minutes': {
        // Stored as milliseconds because that is what the engine schedules in; shown in
        // minutes because that is what a person means.
        const ms = Number(action.config.delayMs ?? 0);
        return (
          <span className="inline">
            <input type="number" name={name} min={0} step={1} style={{ width: 90 }}
              defaultValue={ms ? String(Math.round(ms / MINUTES_TO_MS)) : '60'}
              required={field.required} />
            <span className="muted">minutes</span>
          </span>
        );
      }
      case 'number':
        return <input type="number" name={name} defaultValue={value} required={field.required} />;
      default:
        return <input name={name} defaultValue={value} required={field.required}
          placeholder={field.placeholder} />;
    }
  })();

  const caption = (
    <>
      {field.label}{field.required ? <span className="pf-req" aria-hidden="true">*</span> : null}
    </>
  );

  // A pool is a set of checkboxes, each with its own <label>. Wrapping those in another
  // <label> is invalid, and browsers do not reject it — they rearrange the tree, which
  // is how a page ends up hydrating against markup nobody wrote. So a control that
  // carries its own labels gets a caption and a group role instead of a label.
  if (field.kind === 'member_pool') {
    return (
      <div className="step-field" role="group" aria-label={field.label}>
        <span className="step-label">{caption}</span>
        {body}
        {field.hint ? <span className="muted">{field.hint}</span> : null}
      </div>
    );
  }

  return (
    <label className="step-field">
      <span className="step-label">{caption}</span>
      {body}
      {field.hint ? <span className="muted">{field.hint}</span> : null}
    </label>
  );
}


type Nested = { id: string; type: ActionType; config: Record<string, unknown> };

/** What a nested step does, in words, with the template or stage it points at named. */
function describe(a: Nested, options: BuilderOptions): string {
  const spec = ACTION_SPECS[a.type];
  const c = a.config;
  const name = (list: { id: string; label: string }[], id: unknown) => list.find((x) => x.id === id)?.label;
  const target = name(options.templates, c.templateId) ?? name(options.stages, c.stageId);
  const sub = name(options.subStages, c.subStageId);
  return `${spec?.label ?? a.type}${target ? `: ${target}` : ''}${sub ? ` / ${sub}` : ''}`;
}

function BranchSummary({ config, options }: { config: Record<string, unknown>; options: BuilderOptions }) {
  const paths = (Array.isArray(config.paths) ? config.paths : []) as { label?: string; conditions: { any?: { all?: { key: string; op: string; value?: unknown }[] }[] } | null; actions: Nested[] }[];
  const otherwise = (Array.isArray(config.otherwise) ? config.otherwise : []) as Nested[];
  const label = (v: unknown) => options.names?.[String(v)] ?? options.stages.find((x) => x.id === v)?.label ?? options.subStages.find((x) => x.id === v)?.label ?? String(v);
  return (
    <ul className="step-paths">
      {paths.map((p, i) => (
        <li key={i}>
          <b>{p.label || `Path ${i + 1}`}</b>
          {p.conditions?.any?.length ? <span className="muted"> · when {p.conditions.any.map((g) => (g.all ?? []).map((l) => `${l.key.replace(/_/g, ' ')} ${l.op.replace(/_/g, ' ')} ${Array.isArray(l.value) ? l.value.map(label).join(', ') : label(l.value)}`).join(' and ')).join(' or ')}</span> : null}
          {' → '}{p.actions.length ? p.actions.map((a) => describe(a, options)).join(', ') : 'do nothing'}
        </li>
      ))}
      <li><b>Otherwise</b> → {otherwise.length ? otherwise.map((a) => describe(a, options)).join(', ') : 'do nothing'}</li>
    </ul>
  );
}
