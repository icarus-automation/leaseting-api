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

process.env.RESEND_API_KEY = '';
process.env.EMAIL_FROM = '';
process.env.STAFF_APP_URL = 'http://localhost:4200';
process.env.DOCS_BASE_URL = 'http://docs.test';
