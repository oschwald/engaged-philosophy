-- EmDash 1.7.1 creates this index in its core migration 100_options_prefix_index
-- with IF NOT EXISTS, so creating it here first is safe in either order.
CREATE INDEX IF NOT EXISTS idx_options_name_nocase
ON options (name COLLATE NOCASE);

DROP INDEX IF EXISTS idx_ep_options_name_nocase;
