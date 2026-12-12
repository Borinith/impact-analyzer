CREATE TABLE "client_chunks" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"run_id" bigint NOT NULL,
	"path" text NOT NULL,
	"symbol" text NOT NULL,
	"start_line" integer NOT NULL,
	"end_line" integer NOT NULL,
	"body" text NOT NULL,
	"body_tsv" "tsvector" NOT NULL
);
--> statement-breakpoint
ALTER TABLE "client_chunks" ADD CONSTRAINT "client_chunks_run_id_index_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."index_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "client_chunks_run_path_symbol_line_uq" ON "client_chunks" USING btree ("run_id","path","symbol","start_line");--> statement-breakpoint
CREATE INDEX "client_chunks_tsv_idx" ON "client_chunks" USING gin ("body_tsv");--> statement-breakpoint
CREATE INDEX "client_chunks_run_idx" ON "client_chunks" USING btree ("run_id");