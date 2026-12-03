BEGIN;

-- Existing listings remain approved.
ALTER TABLE cars
ADD COLUMN IF NOT EXISTS moderation_status
VARCHAR(20) NOT NULL DEFAULT 'approved';

ALTER TABLE cars
ADD COLUMN IF NOT EXISTS moderation_reason TEXT;

ALTER TABLE cars
ADD COLUMN IF NOT EXISTS moderated_by BIGINT
REFERENCES admins(id) ON DELETE SET NULL;

ALTER TABLE cars
ADD COLUMN IF NOT EXISTS moderated_at TIMESTAMPTZ;

-- New listings must wait for administrator approval.
ALTER TABLE cars
ALTER COLUMN moderation_status SET DEFAULT 'pending';

-- Enforce valid moderation states.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'cars_moderation_status_check'
    ) THEN
        ALTER TABLE cars
        ADD CONSTRAINT cars_moderation_status_check
        CHECK (
            moderation_status IN (
                'pending',
                'approved',
                'rejected',
                'removed'
            )
        );
    END IF;
END $$;

-- Efficient filtering for public listings and admin queues.
CREATE INDEX IF NOT EXISTS cars_moderation_created_idx
ON cars(moderation_status, created_at_ms DESC);

COMMIT;