import { config } from '../../config/env.js';
import { logger } from '../../lib/logger.js';

/**
 * Optional LLM provider abstraction. The default provider is "none" and the
 * pipeline must work without it. "openai-compatible" talks to any
 * /v1/chat/completions endpoint, including a local Ollama server (free).
 */

export class NoneProvider {
  name = 'none';
  async rerank(candidates) {
    return { candidates, used: false };
  }
}

export class OpenAICompatibleProvider {
  name = 'openai-compatible';
  constructor({ baseUrl, apiKey, model }) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
    this.model = model;
  }

  async chat(messages, { timeoutMs = 60_000 } = {}) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
        body: JSON.stringify({ model: this.model, messages, temperature: 0.2, response_format: { type: 'json_object' } }),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
      const json = await res.json();
      return json.choices?.[0]?.message?.content || '';
    } finally {
      clearTimeout(t);
    }
  }

  /**
   * Re-ranks and titles heuristic candidates. Any failure falls back to the
   * heuristic order, so the LLM is never a hard dependency.
   */
  async rerank(candidates, { count, language } = {}) {
    if (!candidates.length) return { candidates, used: false };
    const top = candidates.slice(0, Math.min(candidates.length, Math.max(count * 3, 8)));
    const prompt = [
      'You help choose short-form video highlights. Keep the original language of the excerpts; do not translate.',
      `Return JSON: {"ranked":[{"index":<number>,"title":"<short title in the same language>","score":<0-1>,"reason":"<one line>"}]}`,
      `Pick the ${count} most engaging, self-contained moments. Language hint: ${language || 'unknown'}.`,
      'Candidates:',
      ...top.map((c, i) => `${i}: [${c.start.toFixed(1)}-${c.end.toFixed(1)}s] ${c.excerpt.slice(0, 400)}`),
    ].join('\n');
    try {
      const content = await this.chat([{ role: 'user', content: prompt }]);
      const parsed = JSON.parse(content);
      if (!Array.isArray(parsed.ranked)) throw new Error('bad shape');
      const out = [];
      for (const r of parsed.ranked) {
        const c = top[Number(r.index)];
        if (!c || out.includes(c)) continue;
        out.push({ ...c, title: typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 140) : c.title, score: Number.isFinite(Number(r.score)) ? Number(r.score) : c.score, reason: r.reason ? `LLM: ${String(r.reason).slice(0, 200)}` : c.reason });
      }
      for (const c of candidates) if (!out.includes(c)) out.push(c);
      return { candidates: out, used: true };
    } catch (err) {
      logger.warn({ err: err.message }, 'LLM rerank failed; using heuristic order');
      return { candidates, used: false, error: err.message };
    }
  }
}

export function getLlmProvider() {
  if (config.HIGHLIGHT_LLM_PROVIDER === 'openai-compatible') {
    return new OpenAICompatibleProvider({ baseUrl: config.LLM_BASE_URL, apiKey: config.LLM_API_KEY, model: config.LLM_MODEL });
  }
  return new NoneProvider();
}
