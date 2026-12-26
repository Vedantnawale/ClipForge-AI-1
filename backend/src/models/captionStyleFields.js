/**
 * Mongoose fields of the caption design system, shared by the clip and the
 * timeline models. All optional: a missing or null field means "not set".
 * (lib/validate.js holds the allowed ranges.)
 */
export const captionDesignFields = {
  accentFont: { type: String },
  italic: { type: Boolean },
  align: { type: String },
  letterSpacing: { type: Number },
  lineSpacing: { type: Number },
  shadow: { type: Number },
  outlineWidth: { type: Number },
  outlineColor: { type: String },
  backgroundColor: { type: String },
  backgroundOpacity: { type: Number },
  borderRadius: { type: Number },
  positionY: { type: Number },
  safeZones: { type: Boolean },
  avoidFaces: { type: Boolean },
  speed: { type: Number },
  enter: { type: String },
  exit: { type: String },
  gradient: { type: Boolean },
  gradientColor: { type: String },
  depth: { type: String },
};
