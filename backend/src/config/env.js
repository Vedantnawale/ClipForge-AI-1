import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, '..', '..');

// Load backend/.env first, then the repo-root .env as a fallback.
dotenv.config({ path: path.join(backendRoot, '.env') });
dotenv.config({ path: path.join(backendRoot, '..', '.env') });

const bool = z
  .string()
  .optional()
  .transform((v) => (v === undefined ? undefined : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.string().default('info'),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  COOKIE_NAME: z.string().default('cf_token'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),

  MONGODB_URI: z.string().default('mongodb://127.0.0.1:27017/clipforge'),
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),

  MEDIA_DIR: z.string().default('./media'),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(2048),
  MAX_SOURCE_DURATION_SEC: z.coerce.number().positive().default(7200),

  FFMPEG_PATH: z.string().default('ffmpeg'),
  FFPROBE_PATH: z.string().default('ffprobe'),
  FFMPEG_THREADS: z.coerce.number().int().min(0).default(2),

  AI_SERVICE_URL: z.string().url().default('http://127.0.0.1:8001'),
  TRANSCRIBE_TIMEOUT_MIN: z.coerce.number().positive().default(90),

  PROCESSING_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  RENDER_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  WORKER_EMBEDDED: bool.default('true'),

  HIGHLIGHT_LLM_PROVIDER: z.enum(['none', 'openai-compatible']).default('none'),
  LLM_BASE_URL: z.string().default('http://127.0.0.1:11434/v1'),
  LLM_API_KEY: z.string().default(''),
  LLM_MODEL: z.string().default('llama3.2'),

  CAPTION_FONT: z.string().default('DejaVu Sans'),
  /** Folder of the bundled caption fonts; empty = shared/fonts of this checkout. */
  FONTS_DIR: z.string().default(''),

  // admin panel and analytics
  ADMIN_EMAILS: z.string().default(''), // comma-separated emails that are admins without a database change
  ANALYTICS_ENABLED: bool.default('true'),
  ANALYTICS_RETENTION_DAYS: z.coerce.number().int().min(1).default(400),
  GEOIP_DB: z.string().default(''), // path of a MaxMind GeoLite2-City.mmdb (optional)
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  console.error(`Invalid environment configuration:\n${issues}`);
  process.exit(1);
}

const env = parsed.data;

export const config = {
  ...env,
  isProd: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',
  backendRoot,
  mediaDir: path.isAbsolute(env.MEDIA_DIR) ? env.MEDIA_DIR : path.resolve(backendRoot, env.MEDIA_DIR),
  maxUploadBytes: Math.floor(env.MAX_UPLOAD_MB * 1024 * 1024),
  /** The bundled caption fonts (libass reads this folder; the editor loads the same files). */
  fontsDir: env.FONTS_DIR ? path.resolve(backendRoot, env.FONTS_DIR) : path.resolve(backendRoot, '..', 'shared', 'fonts'),
};

export default config;
