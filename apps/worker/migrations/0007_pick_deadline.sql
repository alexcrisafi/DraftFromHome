-- M10-T26 (D-083, DEV-021): when the open pack's timer ends, written when the
-- pack is opened (opened_at + 1 minute per card, at most 15). NULL without a
-- timer. The cron reads it through the partial index.
ALTER TABLE draft_players ADD COLUMN deadline_at INTEGER;
UPDATE draft_players SET deadline_at = opened_at + 900000 WHERE opened_at IS NOT NULL;
CREATE INDEX draft_players_deadline_idx ON draft_players (deadline_at) WHERE deadline_at IS NOT NULL;
