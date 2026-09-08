import "dotenv/config";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    // Base accounts. Prisma 7 seeds only through an explicit `prisma db seed`.
    seed: "bun prisma/seeds/index.ts",
  },
  datasource: {
    url: env("DATABASE_URL"),
  },
});
