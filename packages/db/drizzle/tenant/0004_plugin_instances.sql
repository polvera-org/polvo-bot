DROP INDEX "automations_source_uq";--> statement-breakpoint
ALTER TABLE "automations" ADD COLUMN "source_instance" text;--> statement-breakpoint
ALTER TABLE "automations" ADD COLUMN "source_params" jsonb;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "managed_by_plugin" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "managed_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "workspaces_managed_uq" ON "workspaces" USING btree ("managed_by_plugin","managed_key") WHERE "workspaces"."managed_by_plugin" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "automations_source_uq" ON "automations" USING btree ("source_plugin","source_key",coalesce("source_instance", '')) WHERE "automations"."source_plugin" is not null and "automations"."deleted_at" is null;