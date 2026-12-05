CREATE SCHEMA "registration";
--> statement-breakpoint
CREATE SEQUENCE "registration"."applicant_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "registration"."account" (
	"username" text PRIMARY KEY NOT NULL,
	"password_hash" text NOT NULL,
	"role" text NOT NULL,
	"subject" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "registration"."applicant" (
	"applicant_id" text PRIMARY KEY DEFAULT 'A' || lpad(nextval('registration.applicant_seq')::text, 7, '0') NOT NULL,
	"name" text NOT NULL,
	"dob" date NOT NULL,
	"district_prefs" text[] NOT NULL,
	"needs_ground_floor" boolean NOT NULL,
	"needs_scribe" boolean NOT NULL,
	"waiver_eligible" boolean NOT NULL,
	"applied_at" timestamp with time zone NOT NULL,
	"photo_key" text NOT NULL,
	"photo_version" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "registration"."inbox" (
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_consumer_event_id_pk" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
CREATE TABLE "registration"."outbox" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"stream" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "outbox_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE INDEX "outbox_unpublished_idx" ON "registration"."outbox" USING btree ("id") WHERE published_at IS NULL;