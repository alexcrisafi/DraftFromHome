-- Pick timer and autopick (M10-T9, D-059, DEV-015): the elo of the cube card,
-- the pack the player opened and when, and an index on the open timers.
ALTER TABLE cube_cards ADD COLUMN elo REAL;
ALTER TABLE draft_players ADD COLUMN open_pick_no INTEGER;
ALTER TABLE draft_players ADD COLUMN opened_at INTEGER;
CREATE INDEX draft_players_open_timer_idx ON draft_players (opened_at) WHERE opened_at IS NOT NULL;
