/**
 * Word-timing helpers for animated captions. They live in shared/captions so
 * the editor's preview groups and times words exactly like the export does.
 */
export { tokenizeWords, wordsMatchText, distributeWords, ensureWords, wordsRelativeTo, groupLines } from '../../../shared/captions/words.js';
