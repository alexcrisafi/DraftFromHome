-- One player per seat in a draft (D-029, D-039). Seats are NULL until the
-- start; NULLs do not conflict.
CREATE UNIQUE INDEX draft_players_draft_seat_uq ON draft_players (draft_id, seat_no);
