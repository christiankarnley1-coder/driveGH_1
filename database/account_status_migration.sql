ALTER TABLE sellers
ADD COLUMN IF NOT EXISTS account_status VARCHAR(20) NOT NULL DEFAULT 'active'
CHECK (account_status IN ('active', 'suspended', 'banned'));

ALTER TABLE sellers
ADD COLUMN IF NOT EXISTS suspension_reason TEXT;

ALTER TABLE sellers
ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;

ALTER TABLE sellers
ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ;


ALTER TABLE buyers
ADD COLUMN IF NOT EXISTS account_status VARCHAR(20) NOT NULL DEFAULT 'active'
CHECK (account_status IN ('active', 'suspended', 'banned'));

ALTER TABLE buyers
ADD COLUMN IF NOT EXISTS suspension_reason TEXT;

ALTER TABLE buyers
ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;

ALTER TABLE buyers
ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ;