CREATE SCHEMA "payments";
--> statement-breakpoint
CREATE TABLE "payments"."alarm" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"detail" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payments"."capture" (
	"applicant_id" text PRIMARY KEY NOT NULL,
	"intent_id" uuid NOT NULL,
	"gateway_txn_id" text NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	CONSTRAINT "capture_intent_id_unique" UNIQUE("intent_id"),
	CONSTRAINT "capture_gateway_txn_id_unique" UNIQUE("gateway_txn_id")
);
--> statement-breakpoint
CREATE TABLE "payments"."fee_account" (
	"applicant_id" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payments"."inbox" (
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_consumer_event_id_pk" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
CREATE TABLE "payments"."intent" (
	"intent_id" uuid PRIMARY KEY NOT NULL,
	"applicant_id" text NOT NULL,
	"status" text NOT NULL,
	"amount_paise" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "intent_amount_is_fee" CHECK (amount_paise = 50000)
);
--> statement-breakpoint
CREATE TABLE "payments"."outbox" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"stream" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "outbox_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "payments"."raw_callback" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"gateway_txn_id" text NOT NULL,
	"body_sha256" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	CONSTRAINT "raw_callback_once" UNIQUE("gateway_txn_id","body_sha256")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "intent_one_open_per_applicant" ON "payments"."intent" USING btree ("applicant_id") WHERE status IN ('PENDING', 'CALLBACK_RECEIVED');--> statement-breakpoint
CREATE INDEX "outbox_unpublished_idx" ON "payments"."outbox" USING btree ("id") WHERE published_at IS NULL;