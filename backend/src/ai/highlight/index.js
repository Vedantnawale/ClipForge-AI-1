import { selectHighlights, DEFAULT_OPTIONS } from './heuristic.js';
import { getLlmProvider } from '../llm/provider.js';

/**
 * Highlight strategy registry. A strategy receives transcript segments,
 * options and silences and returns { selected, candidates, method, notes }.
 * Add new strategies here (e.g. an audio-energy or embedding-based one).
 */
const strategies = {
  heuristic: async (segments, options, silences) => {
    const result = selectHighlights(segments, options, silences);
    return { ...result, method: 'heuristic', strategy: 'heuristic', notes: 'Local rule-based scoring (cue words, questions, boundaries, speech density).' };
  },
  'heuristic+llm': async (segments, options, silences) => {
    const base = selectHighlights(segments, options, silences);
    const provider = getLlmProvider();
    const { candidates, used, error } = await provider.rerank(base.candidates, { count: options.count, language: options.language });
    if (!used) return { ...base, method: 'heuristic', strategy: 'heuristic+llm', notes: `LLM unavailable (${error || 'provider none'}); heuristic order used.` };
    const selected = [];
    for (const c of candidates) {
      if (selected.length >= options.count) break;
      if (selected.every((s) => overlap(s, c) <= (options.maxOverlapRatio ?? DEFAULT_OPTIONS.maxOverlapRatio))) selected.push(c);
    }
    selected.sort((a, b) => a.start - b.start);
    return { ...base, candidates, selected, method: 'heuristic+llm', strategy: 'heuristic+llm', notes: `Heuristic candidates re-ranked by ${provider.name} (${provider.model || ''}).` };
  },
};

function overlap(a, b) {
  const inter = Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
  const shorter = Math.min(a.end - a.start, b.end - b.start);
  return shorter > 0 ? inter / shorter : 0;
}

export function listStrategies() {
  return Object.keys(strategies);
}

export async function runHighlightSelection(segments, options, silences = [], strategyName) {
  const name = strategyName || (getLlmProvider().name === 'none' ? 'heuristic' : 'heuristic+llm');
  const strategy = strategies[name] || strategies.heuristic;
  return strategy(segments, options, silences);
}
