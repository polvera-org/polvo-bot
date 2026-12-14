CREATE TABLE "nav_prefs" (
	"user_id" text NOT NULL,
	"space_id" uuid NOT NULL,
	"section_order" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"agent_order" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"agent_open" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nav_prefs_user_id_space_id_pk" PRIMARY KEY("user_id","space_id")
);
--> statement-breakpoint
ALTER TABLE "nav_prefs" ADD CONSTRAINT "nav_prefs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nav_prefs" ADD CONSTRAINT "nav_prefs_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "nav_prefs_space_idx" ON "nav_prefs" USING btree ("space_id");
