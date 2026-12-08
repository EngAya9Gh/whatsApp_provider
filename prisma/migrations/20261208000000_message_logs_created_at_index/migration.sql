-- The Logs page and the analytics (QR, Meta API sends, the home page) read one account's messages by date

-- CreateIndex
CREATE INDEX `message_logs_tenant_id_created_at_idx` ON `message_logs`(`tenant_id`, `created_at`);
