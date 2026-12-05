-- Several numbers linked by QR per account: how many each plan includes (null = no limit). Existing plans
-- keep one, as before.

-- AlterTable
ALTER TABLE `plan_settings` ADD COLUMN `max_qr_numbers` INTEGER NULL DEFAULT 1;
