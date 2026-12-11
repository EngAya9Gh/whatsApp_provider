-- When the admin dashboard's password was last set (admin.auth.js). Only a row of ADMIN_EMAIL that has it signs
-- the admin in: rows from before (such as the seed's) are ignored.

-- AlterTable
ALTER TABLE `admins` ADD COLUMN `password_changed_at` DATETIME(3) NULL;
