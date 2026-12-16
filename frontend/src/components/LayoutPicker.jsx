import { LAYOUTS, LAYOUT_CHOICES, LAYOUT_INFO } from '../utils/layout.js';

/** Little 9:16 thumbnails showing how each layout divides the frame. */
export function LayoutThumb({ layout }) {
  if (layout === 'split') return <span className="layout-thumb" style={{ gridTemplateRows: '1fr 1fr' }}><i /><i /></span>;
  if (layout === 'three') return <span className="layout-thumb" style={{ gridTemplateRows: '1fr 1fr 1fr' }}><i /><i /><i /></span>;
  if (layout === 'screenshare') return <span className="layout-thumb" style={{ gridTemplateRows: '3fr 7fr' }}><i /><i style={{ background: 'rgba(148,163,184,0.5)' }} /></span>;
  if (layout === 'fit') return <span className="layout-thumb" style={{ gridTemplateRows: '1fr 2fr 1fr' }}><i style={{ background: 'rgba(148,163,184,0.25)' }} /><i /><i style={{ background: 'rgba(148,163,184,0.25)' }} /></span>;
  if (layout === 'auto') return <span className="layout-thumb" style={{ gridTemplateRows: '1fr 1fr', alignItems: 'center', justifyItems: 'center' }}><i style={{ width: '70%', height: '70%' }} /><i style={{ width: '100%', height: '100%', background: 'rgba(148,163,184,0.35)' }} /></span>;
  return <span className="layout-thumb"><i /></span>;
}

/**
 * Picks a layout preference. `choices` defaults to Auto + every layout; pass
 * `fixedOnly` for a per-shot override where Auto makes no sense.
 */
export default function LayoutPicker({ value, onChange, compact = false, disabled = false, fixedOnly = false }) {
  const ids = fixedOnly ? LAYOUTS : LAYOUT_CHOICES;
  return (
    <div className={`grid gap-2 ${compact ? 'grid-cols-3' : 'grid-cols-2 sm:grid-cols-3'}`} role="radiogroup" aria-label="Layout">
      {ids.map((id) => {
        const info = LAYOUT_INFO[id];
        const active = value === id;
        return (
          <button
            type="button"
            key={id}
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onChange(id)}
            className={`flex items-center gap-3 rounded-box border p-2 text-left transition ${active ? 'border-primary bg-primary/10' : 'border-base-300 hover:border-primary/40'} ${compact ? 'flex-col items-center gap-1 p-2' : ''}`}
          >
            <LayoutThumb layout={id} />
            <span className="min-w-0">
              <span className="block text-sm font-semibold">{info.label}</span>
              {!compact && <span className="block text-xs text-base-content/60">{info.description}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
