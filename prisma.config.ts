import "dotenv/config";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    // Base accounts only. Portfolio fixtures are separate and explicit:
    // `bun run db:seed:demo` locally, `bun run db:seed:prod` for production.
    seed: "bun prisma/seeds/index.ts",
  },
  datasource: {
    url: env("DATABASE_URL"),
  },
});
