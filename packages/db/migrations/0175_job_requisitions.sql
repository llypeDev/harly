CREATE TYPE "public"."job_requisition_reason" AS ENUM('new_role', 'replacement', 'growth', 'other');--> statement-breakpoint
CREATE TYPE "public"."job_requisition_status" AS ENUM('draft', 'pending_approval', 'approved', 'rejected', 'cancelled', 'filled');--> statement-breakpoint
CREATE TABLE "job_requisition_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"requisition_id" uuid NOT NULL,
	"requester_id" text NOT NULL,
	"approver_id" text NOT NULL,
	"status" "job_approval_status" DEFAULT 'pending' NOT NULL,
	"comment" text,
	"decided_at" timestamp with time zone,
	"decided_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_requisitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"department" text,
	"location" text,
	"region" text,
	"employment_type" "employment_type" DEFAULT 'full_time' NOT NULL,
	"workplace_type" "workplace_type" DEFAULT 'onsite' NOT NULL,
	"openings" integer DEFAULT 1 NOT NULL,
	"salary_min" integer,
	"salary_max" integer,
	"currency" text,
	"salary_period" text,
	"target_start_date" date,
	"reason" "job_requisition_reason" DEFAULT 'new_role' NOT NULL,
	"justification" text,
	"hiring_manager_id" text,
	"requested_by_id" text NOT NULL,
	"status" "job_requisition_status" DEFAULT 'draft' NOT NULL,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "requisition_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD COLUMN "require_requisition_to_publish" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "job_requisition_approvals" ADD CONSTRAINT "job_requisition_approvals_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_requisition_approvals" ADD CONSTRAINT "job_requisition_approvals_requisition_id_job_requisitions_id_fk" FOREIGN KEY ("requisition_id") REFERENCES "public"."job_requisitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_requisition_approvals" ADD CONSTRAINT "job_requisition_approvals_requester_id_user_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_requisition_approvals" ADD CONSTRAINT "job_requisition_approvals_approver_id_user_id_fk" FOREIGN KEY ("approver_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_requisition_approvals" ADD CONSTRAINT "job_requisition_approvals_decided_by_id_user_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_requisitions" ADD CONSTRAINT "job_requisitions_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_requisitions" ADD CONSTRAINT "job_requisitions_hiring_manager_id_user_id_fk" FOREIGN KEY ("hiring_manager_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_requisitions" ADD CONSTRAINT "job_requisitions_requested_by_id_user_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_requisition_approvals_workspace_idx" ON "job_requisition_approvals" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "job_requisition_approvals_requisition_idx" ON "job_requisition_approvals" USING btree ("requisition_id");--> statement-breakpoint
CREATE INDEX "job_requisition_approvals_approver_status_idx" ON "job_requisition_approvals" USING btree ("approver_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "job_requisition_approvals_pending_idx" ON "job_requisition_approvals" USING btree ("requisition_id") WHERE "job_requisition_approvals"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "job_requisitions_workspace_number_idx" ON "job_requisitions" USING btree ("workspace_id","number");--> statement-breakpoint
CREATE INDEX "job_requisitions_workspace_status_idx" ON "job_requisitions" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX "job_requisitions_requested_by_idx" ON "job_requisitions" USING btree ("requested_by_id");--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_requisition_id_job_requisitions_id_fk" FOREIGN KEY ("requisition_id") REFERENCES "public"."job_requisitions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_requisition_idx" ON "jobs" USING btree ("requisition_id") WHERE "jobs"."requisition_id" is not null and "jobs"."deleted_at" is null;