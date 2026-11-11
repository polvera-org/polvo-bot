import { defineConfig } from "drizzle-kit";

/**
 * Tenant target: per-space tables, including the research and GitHub tables. Defined with `pgTable`
 * (no pgSchema), so the SQL is unqualified and lands in `drizzle/tenant`; it is applied
 * inside each `space_<hex>` schema with `search_path` pinned to it.
 */
export default defineConfig({
  dialect: "postgresql",
  schema: ["./src/schema/tenant.ts", "./src/schema/research.ts", "./src/schema/github.ts"],
  out: "./drizzle/tenant",
});
