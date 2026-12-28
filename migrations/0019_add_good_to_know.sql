-- Migration number: 0019
-- Non-destructive add of optional good_to_know text column to anime table.
-- Public visibility is managed via the existing section_visibility JSON ("goodToKnow", defaulting to true).

ALTER TABLE anime ADD COLUMN good_to_know TEXT;
