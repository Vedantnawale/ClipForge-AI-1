import { useMemo, useState } from 'react';
import { SpellCheck as SpellIcon, Check, X, BookMarked, Loader2 } from 'lucide-react';
import { metaApi } from '../../api/client.js';
import { trackFeature } from '../../utils/track.js';
import { captionWords, pendingFixes, loadWordFixes, saveWordFixes, rememberFix, forgetFix, ignoreWord } from '../../utils/wordFixes.js';

/**
 * Spelling help for the captions. English words spoken in Hindi come back
 * spelt by sound ("distraikted"); this lists the words that look like that
 * with the English words they sound like. Picking one fixes the word in this
 * clip and remembers the correction, so the same word is offered as a
 * one-click fix on every other clip. "Keep" stops a correct word from being
 * listed again.
 *
 * `onFix([{ from, to }])` applies corrections to the clip's captions.
 */
export default function SpellCheck({ captions, onFix }) {
  const [store, setStore] = useState(loadWordFixes);
  const [found, setFound] = useState(null); // { word: [suggestions] } from the last check
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState({});
  const [showMine, setShowMine] = useState(false);
  const [mine, setMine] = useState({ from: '', to: '' });

  const words = useMemo(() => captionWords(captions), [captions]);
  const pending = useMemo(() => pendingFixes(captions, store), [captions, store]);
  const rows = Object.entries(found || {}).filter(([w]) => words.has(w) && !store.fixes[w] && !store.ignored.includes(w));
  const saved = Object.entries(store.fixes);

  const keep = (next) => { setStore(next); saveWordFixes(next); };
  const check = async () => {
    setBusy(true);
    setError('');
    try {
      const list = [...words.keys()].filter((w) => !store.fixes[w] && !store.ignored.includes(w));
      const r = await metaApi.spelling(list);
      setFound(r.suggestions || {});
    } catch (e) {
      setError(e?.response?.data?.error?.message || e.message || 'Could not check the spelling');
    } finally { setBusy(false); }
  };
  const fix = (from, to) => {
    const value = String(to || '').trim();
    if (!value || value.toLowerCase() === from) return;
    keep(rememberFix(store, from, value));
    onFix([{ from, to: value }]);
    trackFeature('spell-check');
  };
  const addMine = () => {
    const from = mine.from.trim().toLowerCase(), to = mine.to.trim();
    if (!from || !to || /\s/.test(from)) return;
    keep(rememberFix(store, from, to));
    if (words.has(from)) onFix([{ from, to }]);
    setMine({ from: '', to: '' });
  };

  return (
    <div className="mb-2 rounded-lg border border-base-300 p-2 text-xs" data-testid="spell-check">
      <div className="flex flex-wrap items-center gap-1">
        <button type="button" className="btn btn-outline btn-xs" onClick={check} disabled={busy} title="List the words that look misspelt, with the English words they sound like">
          {busy ? <Loader2 size={12} className="animate-spin" /> : <SpellIcon size={12} />} Check spelling
        </button>
        <button type="button" className={`btn btn-xs ${showMine ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setShowMine(!showMine)} title="The corrections you saved; they are offered on every clip">
          <BookMarked size={12} /> My corrections ({saved.length})
        </button>
        {found && !rows.length && !busy && <span className="text-base-content/60" data-testid="spell-clean">No more words to check in this clip.</span>}
        {error && <span className="text-error">{error}</span>}
      </div>

      {pending.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1 rounded bg-warning/10 p-1.5" data-testid="spell-pending">
          <span>{pending.length === 1 ? '1 word matches' : `${pending.length} words match`} your saved corrections:</span>
          {pending.slice(0, 6).map((p) => <span key={p.from} className="badge badge-ghost badge-sm">{p.from} → {p.to}</span>)}
          {pending.length > 6 && <span className="text-base-content/60">+{pending.length - 6} more</span>}
          <button type="button" className="btn btn-warning btn-xs" onClick={() => onFix(pending)}><Check size={12} /> Fix {pending.length === 1 ? 'it' : 'all'}</button>
        </div>
      )}

      {rows.length > 0 && (
        <ul className="scrollbar-thin mt-2 max-h-56 space-y-1 overflow-auto" data-testid="spell-rows">
          {rows.map(([word, options]) => (
            <li key={word} className="flex flex-wrap items-center gap-1 rounded bg-base-200/60 p-1" data-testid="spell-row">
              <span className="min-w-24 font-semibold">{word}{words.get(word) > 1 ? <span className="font-normal text-base-content/60"> ×{words.get(word)}</span> : null}</span>
              {options.map((o) => (
                <button key={o} type="button" className="btn btn-outline btn-xs normal-case" onClick={() => fix(word, o)} title={`Change "${word}" to "${o}" in this clip and remember it`}>{o}</button>
              ))}
              <input className="input input-bordered input-xs w-28" placeholder="or type it" value={typed[word] || ''} onChange={(e) => setTyped({ ...typed, [word]: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') fix(word, typed[word]); }} aria-label={`Correct spelling of ${word}`} />
              <button type="button" className="btn btn-ghost btn-xs" disabled={!String(typed[word] || '').trim()} onClick={() => fix(word, typed[word])} title="Use what you typed"><Check size={12} /></button>
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => keep(ignoreWord(store, word))} title="This word is right: do not list it again"><X size={12} /> Keep</button>
            </li>
          ))}
        </ul>
      )}

      {showMine && (
        <div className="mt-2 space-y-1" data-testid="spell-mine">
          <div className="flex flex-wrap items-center gap-1">
            <input className="input input-bordered input-xs w-28" placeholder="Wrong word" value={mine.from} onChange={(e) => setMine({ ...mine, from: e.target.value })} aria-label="Wrong word" />
            <span>→</span>
            <input className="input input-bordered input-xs w-28" placeholder="Correct word" value={mine.to} onChange={(e) => setMine({ ...mine, to: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') addMine(); }} aria-label="Correct word" />
            <button type="button" className="btn btn-outline btn-xs" disabled={!mine.from.trim() || !mine.to.trim() || /\s/.test(mine.from.trim())} onClick={addMine}>Add</button>
          </div>
          {saved.length === 0 && <p className="text-base-content/60">Nothing saved yet. A correction you pick above is remembered here.</p>}
          <div className="flex flex-wrap gap-1">
            {saved.map(([from, to]) => (
              <span key={from} className="badge badge-ghost gap-1">{from} → {to}
                <button type="button" onClick={() => keep(forgetFix(store, from))} title="Forget this correction" aria-label={`Forget ${from}`}><X size={11} /></button>
              </span>
            ))}
          </div>
          {store.ignored.length > 0 && <p className="text-base-content/60">Kept as they are: {store.ignored.join(', ')} <button type="button" className="link" onClick={() => keep({ ...store, ignored: [] })}>list them again</button></p>}
        </div>
      )}
    </div>
  );
}
