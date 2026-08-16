-- CreateEnum
CREATE TYPE "SmsLogOrigin" AS ENUM ('SCHEDULED', 'MANUAL');

-- AlterTable
ALTER TABLE "sms_logs" ADD COLUMN     "origin" "SmsLogOrigin" NOT NULL DEFAULT 'SCHEDULED';
