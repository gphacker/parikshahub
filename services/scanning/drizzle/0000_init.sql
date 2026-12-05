CREATE SCHEMA "scanning";
--> statement-breakpoint
CREATE TABLE "scanning"."batch" (
	"batch_id" text PRIMARY KEY NOT NULL,
	"hub_id" text NOT NULL,
	"manifest_count" integer NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scanning"."inbox" (
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_consumer_event_id_pk" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
CREATE TABLE "scanning"."manifest_item" (
	"batch_id" text NOT NULL,
	"sheet_id" text NOT NULL,
	"sha256" text NOT NULL,
	CONSTRAINT "manifest_item_batch_id_sheet_id_pk" PRIMARY KEY("batch_id","sheet_id")
);
--> statement-breakpoint
CREATE TABLE "scanning"."outbox" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"stream" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "outbox_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "scanning"."sheet" (
	"sheet_id" text PRIMARY KEY NOT NULL,
	"sha256" text NOT NULL,
	"object_key" text NOT NULL,
	"first_batch_id" text NOT NULL,
	"status" text NOT NULL,
	"candidate_id" text,
	"shift" smallint,
	"responses" text,
	"received_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scanning"."upload_observation" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"sheet_id" text NOT NULL,
	"batch_id" text NOT NULL,
	"hub_id" text NOT NULL,
	"sha256" text NOT NULL,
	"outcome" text NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "outbox_unpublished_idx" ON "scanning"."outbox" USING btree ("id") WHERE published_at IS NULL;--> statement-breakpoint
CREATE INDEX "sheet_status_received" ON "scanning"."sheet" USING btree ("status","received_at");