-- M10-T37 (D-095, DEV-023): an invite can point to a draft of the group.
ALTER TABLE group_invites ADD COLUMN draft_id TEXT REFERENCES drafts (id) ON DELETE SET NULL;
