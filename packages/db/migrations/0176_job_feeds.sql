ALTER TABLE "jobs" ADD COLUMN "include_in_job_feeds" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "job_feeds_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "job_feed_contact_email" text;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "job_feed_linkedin_company_id" text;