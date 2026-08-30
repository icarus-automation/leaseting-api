import 'dotenv/config';
import { z } from 'zod';

/**
 * An optional secret that may be present but blank.
 *
 * `KEY=` in a .env file is how everyone writes "not set", but it reaches the
 * process as an empty string, which is *present* — so a plain
 * `.min(1).optional()` rejects it and the app exits at boot over a key that
 * was deliberately left empty. Blank is normalised to absent before validation.
 */
const optionalSecret = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(1).optional(),
);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  // Defaults match the frontend's API_BASE_URL (src/app/core/config/api.ts).
  APP_URL: z.string().default('http://localhost:8000'),
  PORT: z.coerce.number().int().positive().default(8000),

  DATABASE_URL: z.string().startsWith('postgresql://').min(1),

  BETTER_AUTH_SECRET: z.string().min(32),

  R2_ACCOUNT_ID: z.string().min(1),
  R2_ACCESS_KEY_ID: z.string().min(1),
  R2_SECRET_ACCESS_KEY: z.string().min(1),
  R2_BUCKET: z.string().min(1),

  CORS_ALLOWED_ORIGINS: z
    .string()
    .default('http://localhost:4200')
    .transform((s) => s.split(',').map((o) => o.trim()).filter(Boolean)),

  /** Native app scheme (app.json). Added to Better Auth trustedOrigins. */
  MOBILE_APP_SCHEME: z.string().min(1).default('residencecare'),

  // Optional integrations — features gate off cleanly when unset.
  /** Semaphore (semaphore.co) — PH SMS gateway for SOA summaries. */
  SEMAPHORE_API_KEY: optionalSecret,
  /** Optional registered sender; without it Semaphore uses its default sender. */
  SEMAPHORE_SENDER_NAME: optionalSecret,

  /** OpenRouter — AI receipt scanning. Feature gates off cleanly when unset. */
  OPENROUTER_API_KEY: optionalSecret,
  /** Vision-capable model id; cheap + strong OCR by default. */
  OPENROUTER_MODEL: z.string().min(1).default('google/gemini-2.5-flash'),

  /**
   * DeepSeek — the default provider behind every one of Kit's model calls.
   * Optional by design: each feature gates off cleanly when unset, from
   * KitEvent.flavor staying NULL to /document reporting that it is not
   * configured.
   */
  DEEPSEEK_API_KEY: optionalSecret,

  /**
   * Which model runs each job, as `provider:modelId`.
   *
   * Providers are `deepseek` and `openrouter`; the latter reaches Anthropic,
   * OpenAI, Google and the open-weight models through the key already used for
   * receipt scanning. Split per role because the jobs are not alike — routing
   * is short, frequent and wants to be cheap, while a document is one long
   * call an hour where quality is the whole point. Changing either is an
   * environment change, not a deploy.
   */
  KIT_MODEL_ROUTER: z.string().min(1).default('deepseek:deepseek-chat'),
  KIT_MODEL_CHAT: z.string().min(1).default('deepseek:deepseek-chat'),
  KIT_MODEL_DOCUMENT: z.string().min(1).default('deepseek:deepseek-chat'),
  KIT_MODEL_FLAVOR: z.string().min(1).default('deepseek:deepseek-chat'),
  /** Grid filter bar — short, frequent, and someone is watching the table. */
  KIT_MODEL_FILTER: z.string().min(1).default('deepseek:deepseek-chat'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment variables:', z.treeifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;
export type Env = z.infer<typeof schema>;
