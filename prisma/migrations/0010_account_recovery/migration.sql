-- An account belongs to a mobile number, so losing the number would lose the account. A person can move it to another
-- number while signed in, or later with a recovery code they wrote down. Only the digest of that code is kept.
ALTER TYPE "OtpPurpose" ADD VALUE 'CHANGE_PHONE';
ALTER TYPE "OtpPurpose" ADD VALUE 'RECOVER';

ALTER TABLE users
  ADD COLUMN recovery_digest text UNIQUE,
  ADD COLUMN recovery_made_at timestamptz(3),
  ADD CONSTRAINT users_recovery_whole CHECK ((recovery_digest IS NULL) = (recovery_made_at IS NULL));
