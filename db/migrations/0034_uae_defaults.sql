-- New clubs start with the UAE's currency and time zone. A club that already exists keeps what it has set.
ALTER TABLE branches ALTER COLUMN currency SET DEFAULT 'AED', ALTER COLUMN time_zone SET DEFAULT 'Asia/Dubai';
ALTER TABLE organisations ALTER COLUMN default_currency SET DEFAULT 'AED', ALTER COLUMN default_time_zone SET DEFAULT 'Asia/Dubai';
