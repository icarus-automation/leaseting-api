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
  APP_URL: z.string().default('http://localhost:8000'),
  PORT: z.coerce.number().int().positive().default(8000),

  DATABASE_URL: z.string().startsWith('postgresql://').min(1),

  BETTER_AUTH_SECRET: z.string().min(32),

  // Google sign-in for staff. Blank disables it and the process still starts.
  GOOGLE_CLIENT_ID: optionalSecret,
  GOOGLE_CLIENT_SECRET: optionalSecret,

  R2_ACCOUNT_ID: z.string().min(1),
  R2_ACCESS_KEY_ID: z.string().min(1),
  R2_SECRET_ACCESS_KEY: z.string().min(1),
  R2_BUCKET: z.string().min(1),

  CORS_ALLOWED_ORIGINS: z
    .string()
    .default('http://localhost:4200')
    .transform((s) => s.split(',').map((o) => o.trim()).filter(Boolean)),

  MOBILE_APP_SCHEME: z.string().min(1).default('residencecare'),

  SEMAPHORE_API_KEY: optionalSecret,
  SEMAPHORE_SENDER_NAME: optionalSecret,

  OPENROUTER_API_KEY: optionalSecret,
  OPENROUTER_MODEL: z.string().min(1).default('google/gemini-2.5-flash'),

  DEEPSEEK_API_KEY: optionalSecret,

  KIT_MODEL_ROUTER: z.string().min(1).default('deepseek:deepseek-chat'),
  KIT_MODEL_CHAT: z.string().min(1).default('deepseek:deepseek-chat'),
  KIT_MODEL_DOCUMENT: z.string().min(1).default('deepseek:deepseek-chat'),
  KIT_MODEL_FLAVOR: z.string().min(1).default('deepseek:deepseek-chat'),
  KIT_MODEL_FILTER: z.string().min(1).default('deepseek:deepseek-chat'),

  // Fault injection for the Kit eval only: Kit dataset ids, comma separated, whose
  // reads fail on purpose so the fallback wording can be checked. Refused in production.
  KIT_FAIL_DATASETS: z.string().optional(),

  // Without RESEND_API_KEY, emails are logged instead of sent (local dev).
  RESEND_API_KEY: optionalSecret,
  EMAIL_FROM: optionalSecret,

  // The staff web app, which serves invitation, set-password, and reset links.
  STAFF_APP_URL: z.url().default('http://localhost:4200'),

  // Linked from tenant emails. Blank in the environment keeps this default.
  RESIDENCE_CARE_DOWNLOAD_URL: z.url().default('https://docs.leaseting.com/residence-care'),

  // The Leaseting help site. Kit reads /llms.txt and each article's .md from it
  // to answer how-to questions, and links its answers to the sections it used.
  DOCS_BASE_URL: z.url().default('https://docs.leaseting.com'),
})
  .refine((config) => !config.RESEND_API_KEY || config.EMAIL_FROM, {
    message: 'EMAIL_FROM is required when RESEND_API_KEY is set, e.g. "Leaseting <no-reply@mail.leaseting.com>"',
    path: ['EMAIL_FROM'],
  })
  // Real invitation emails must not link to a developer's machine.
  .refine(
    (config) =>
      config.NODE_ENV !== 'production' ||
      !config.RESEND_API_KEY ||
      !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(config.STAFF_APP_URL),
    {
      message: 'STAFF_APP_URL must be the staff web app URL in production, e.g. "https://app.leaseting.com"',
      path: ['STAFF_APP_URL'],
    },
  )
  .refine((config) => config.NODE_ENV !== 'production' || !config.KIT_FAIL_DATASETS?.trim(), {
    message: 'KIT_FAIL_DATASETS breaks Kit on purpose for evals and must not be set in production',
    path: ['KIT_FAIL_DATASETS'],
  });

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error(`Invalid environment variables:\n${z.prettifyError(parsed.error)}`);
  process.exit(1);
}

export const env = parsed.data;
export type Env = z.infer<typeof schema>;
