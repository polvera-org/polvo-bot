import { defineConfig } from "drizzle-kit";

/**
 * Landlord target: tables in `public` (BetterAuth + the space registry). SQL lands in
 * `drizzle/landlord`. Generating needs no connection, so there are no credentials here.
 */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/landlord.ts",
  out: "./drizzle/landlord",
});
