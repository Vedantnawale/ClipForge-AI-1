/** Caption design system: styles, the layout plan, its libass writer and its preview state. */
export * from './words.js';
export * from './keywords.js';
export * from './style.js';
export { buildCaptionPlan, maxCharsFor, faceZonesFor } from './plan.js';
export { planToAss, assDocument, assTime, escapeAssText, boxRect, roundedRect } from './ass.js';
export { blockStateAt, wordStateAt, activeBlocks } from './state.js';
export * from './presets.js';
