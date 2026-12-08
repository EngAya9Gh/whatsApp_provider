-- A QR number's keyword auto-replies are kept in the message log too, so its statistics show everything it sent

-- AlterTable
ALTER TABLE `message_logs` MODIFY `message_type` ENUM('OTP', 'CUSTOM', 'INTERACTIVE', 'AUTO_REPLY') NOT NULL DEFAULT 'OTP';
