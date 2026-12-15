ALTER TABLE "hitl_tickets" ADD COLUMN "policy_version" integer;--> statement-breakpoint
ALTER TABLE "hitl_tickets" ADD COLUMN "allowed_profiles" jsonb;