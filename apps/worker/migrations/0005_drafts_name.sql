-- M10-T14, D-064, DEV-016: the name of the draft. NULL means "no name": the
-- messages and lists fall back to the cube name. Existing drafts stay NULL.
ALTER TABLE drafts ADD COLUMN name TEXT;
