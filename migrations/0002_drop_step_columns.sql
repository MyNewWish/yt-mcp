-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

-- v2 uploads a Post in one call with no automatic retries: the Step's saved state, its schedule and
-- the automatic retry count go.
DROP INDEX posts_due;
ALTER TABLE posts DROP COLUMN state;
ALTER TABLE posts DROP COLUMN run_at;
ALTER TABLE posts DROP COLUMN auto_retry_count;
