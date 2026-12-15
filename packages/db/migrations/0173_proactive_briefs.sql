CREATE TABLE "brief_dismissals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"item_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_briefs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"digest_enabled" boolean DEFAULT false NOT NULL,
	"digest_last_sent_on" text,
	"summary_text" text,
	"summary_locale" text,
	"summary_day_key" text,
	"summary_facts_hash" text,
	"summary_generated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "proactive_briefs_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "brief_dismissals" ADD CONSTRAINT "brief_dismissals_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brief_dismissals" ADD CONSTRAINT "brief_dismissals_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_briefs" ADD CONSTRAINT "member_briefs_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_briefs" ADD CONSTRAINT "member_briefs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brief_dismissals_workspace_user_item_uidx" ON "brief_dismissals" USING btree ("workspace_id","user_id","item_key");--> statement-breakpoint
CREATE INDEX "brief_dismissals_created_at_idx" ON "brief_dismissals" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "member_briefs_workspace_user_uidx" ON "member_briefs" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "member_briefs_digest_idx" ON "member_briefs" USING btree ("workspace_id") WHERE "member_briefs"."digest_enabled" = true;