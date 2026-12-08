-- Each account's last ticket number, so a new ticket no longer reads the highest number among all of its tickets.
-- An account's row is created by its first new ticket, starting after the highest number already in use.

-- CreateTable
CREATE TABLE `ticket_counters` (
    `tenant_id` VARCHAR(191) NOT NULL,
    `last_number` INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (`tenant_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ticket_counters` ADD CONSTRAINT `ticket_counters_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

