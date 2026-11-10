-- M10-T36 (D-094, DEV-022): Rome date of the last match reminder sent for the draft.
ALTER TABLE drafts ADD COLUMN match_reminder_on TEXT;
