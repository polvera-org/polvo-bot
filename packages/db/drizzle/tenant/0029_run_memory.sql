ALTER TABLE "runs" ADD COLUMN "memory_sha" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "memory_dir" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "memory_files" integer;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "memory_undo_sha" text;
