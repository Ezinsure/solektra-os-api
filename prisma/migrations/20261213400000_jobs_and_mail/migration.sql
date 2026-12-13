-- Mail records that existed before delivery was built were never sent.
ALTER TABLE "mail_outbox" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'queued';
ALTER TABLE "mail_outbox" ADD COLUMN "template" TEXT NOT NULL DEFAULT '';
ALTER TABLE "mail_outbox" ADD COLUMN "sent_at" TIMESTAMP(3);
ALTER TABLE "mail_outbox" ADD COLUMN "last_error" TEXT;
ALTER TABLE "mail_outbox" ADD COLUMN "provider_id" TEXT;
UPDATE "mail_outbox" SET "status" = 'discarded';

CREATE INDEX "mail_outbox_status_created_at_idx" ON "mail_outbox"("status", "created_at");

ALTER TABLE "notifications" ADD COLUMN "link" TEXT;

-- CreateTable
CREATE TABLE "jobs" (
    "id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 5,
    "run_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "jobs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "jobs_status_run_at_idx" ON "jobs"("status", "run_at");
CREATE INDEX "jobs_finished_at_idx" ON "jobs"("finished_at");
