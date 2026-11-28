-- Phase 0b: the email shown on the resume can differ from the sign-in email.
ALTER TABLE profiles ADD COLUMN contact_email TEXT;
