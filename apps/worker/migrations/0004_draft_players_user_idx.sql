-- The drafts of a user for the home (M10-T1, DEV-010): without it, reading
-- "my drafts" scans the whole of draft_players.
CREATE INDEX draft_players_user_idx ON draft_players (user_id);
