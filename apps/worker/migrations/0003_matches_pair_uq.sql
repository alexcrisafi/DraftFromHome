-- One match per pair in a draft (D-043): the matches are created with
-- INSERT ... ON CONFLICT DO NOTHING, so racing writers create them once.
CREATE UNIQUE INDEX matches_draft_pair_uq ON matches (draft_id, home_user_id, away_user_id);
