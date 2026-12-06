-- Non-destructive, strictly additive migration making identity & document reference numbers optional
-- while preserving Vehicle.chassis_vin as strictly NOT NULL (17-character ISO 3779 VIN).

ALTER TABLE "persons" ALTER COLUMN "nin" DROP NOT NULL;
ALTER TABLE "drivers" ALTER COLUMN "driving_license_number" DROP NOT NULL;
ALTER TABLE "drivers" ALTER COLUMN "license_expiration_date" DROP NOT NULL;
ALTER TABLE "vehicles" ALTER COLUMN "registration_card_number" DROP NOT NULL;
