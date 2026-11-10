
// prisma.config.ts

import path from "path";
import dotenv from "dotenv";
import { defineConfig } from "@prisma/config";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

const directDatabaseUrl = process.env.DIRECT_DATABASE_URL;

if (!directDatabaseUrl) {
  throw new Error("DIRECT_DATABASE_URL is not configured");
}

export default defineConfig({
  schema: "./prisma/schema.prisma",

  datasource: {
    url: directDatabaseUrl,
  },
});
