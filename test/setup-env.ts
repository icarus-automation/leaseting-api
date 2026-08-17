/**
 * Fixed environment for the unit suite. Runs before any module is imported.
 *
 * `env.config.ts` validates `process.env` at import time and calls
 * `process.exit(1)` when a required key is missing. Almost every spec reaches
 * it transitively (spec -> service -> PrismaService -> env), so without this
 * the whole run dies on any machine that has no `.env` — CI included.
 *
 * Every key the schema knows about is set here, not just the required ones,
 * and set unconditionally: `dotenv` never overwrites a key that is already
 * present, so these win over a developer's real `.env`. That is the point —
 * the suite behaves the same on a laptop and on a runner, and local secrets
 * stay out of it. Optional keys are blank, which the schema reads as unset,
 * so features that gate on them are exercised in their off state.
 *
 * Nothing here connects to anything; the values only have to parse.
 */
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://localhost:8000';
process.env.PORT = '8000';

process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
process.env.BETTER_AUTH_SECRET = 'test-better-auth-secret-at-least-32-chars';

process.env.R2_ACCOUNT_ID = 'test-account';
process.env.R2_ACCESS_KEY_ID = 'test-access-key';
process.env.R2_SECRET_ACCESS_KEY = 'test-secret-key';
process.env.R2_BUCKET = 'test-bucket';

process.env.CORS_ALLOWED_ORIGINS = 'http://localhost:4200';

process.env.SEMAPHORE_API_KEY = '';
process.env.SEMAPHORE_SENDER_NAME = '';
process.env.OPENROUTER_API_KEY = '';
process.env.OPENROUTER_MODEL = 'google/gemini-2.5-flash';
process.env.DEEPSEEK_API_KEY = '';

process.env.KIT_MODEL_ROUTER = 'deepseek:deepseek-chat';
process.env.KIT_MODEL_CHAT = 'deepseek:deepseek-chat';
process.env.KIT_MODEL_DOCUMENT = 'deepseek:deepseek-chat';
process.env.KIT_MODEL_FLAVOR = 'deepseek:deepseek-chat';
