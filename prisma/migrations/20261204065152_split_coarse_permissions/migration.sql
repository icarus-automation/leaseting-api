-- Custom roles keep exactly the access they had when three coarse permissions
-- were split into finer ones (src/core/auth/permission-splits.fixture.ts):
--   reports:view         -> reports:view_collections, view_aging, view_occupancy,
--                           view_delinquency, view_revenue, view_deposits, view_parking
--   settings:manage      -> billing_setup:manage, property_types:manage
--   parking_setup:manage -> parking_rates:manage, parking_terminals:manage
-- System roles (owner, admin, member) live in code and need nothing here.
--
-- Additive: the old action stays in the statement, so an API rolled back to the
-- previous image still reads it. The current API ignores codes outside its
-- catalog, and saving the role from the app rewrites the statement without it.
--
-- Idempotent: a role that already holds every new code is left as it is, so this
-- is safe through `prisma migrate deploy` and safe to re-run by hand.
-- organization_roles has no row-level security, so the owner role sees every row.
-- A statement that is not a JSON object grants nothing in the app and is skipped.

WITH "splits" ("old_area", "old_action", "new_area", "new_actions") AS (
  VALUES
    ('reports', 'view', 'reports',
      '["view_collections", "view_aging", "view_occupancy", "view_delinquency", "view_revenue", "view_deposits", "view_parking"]'::jsonb),
    ('settings', 'manage', 'billing_setup', '["manage"]'::jsonb),
    ('settings', 'manage', 'property_types', '["manage"]'::jsonb),
    ('parking_setup', 'manage', 'parking_rates', '["manage"]'::jsonb),
    ('parking_setup', 'manage', 'parking_terminals', '["manage"]'::jsonb)
),
-- Materialized, so no other condition can cast a statement this one skips.
"roles" AS MATERIALIZED (
  SELECT "id", "permission"::jsonb AS "statement"
  FROM "organization_roles"
  WHERE "permission" IS JSON OBJECT
),
-- Each area a role gains actions in: what it already holds there, plus the new ones.
"areas" AS (
  SELECT
    "roles"."id",
    "splits"."new_area",
    (
      SELECT jsonb_agg(DISTINCT "combined"."action" ORDER BY "combined"."action")
      FROM (
        SELECT jsonb_array_elements_text(
          CASE
            WHEN jsonb_typeof("roles"."statement" -> "splits"."new_area") = 'array'
              THEN "roles"."statement" -> "splits"."new_area"
            ELSE '[]'::jsonb
          END
        )
        UNION
        SELECT jsonb_array_elements_text("splits"."new_actions")
      ) AS "combined" ("action")
    ) AS "actions"
  FROM "roles"
  JOIN "splits"
    ON jsonb_typeof("roles"."statement" -> "splits"."old_area") = 'array'
   AND ("roles"."statement" -> "splits"."old_area") ? "splits"."old_action"
),
"mapped" AS (
  SELECT
    "roles"."id",
    "roles"."statement",
    "roles"."statement" || jsonb_object_agg("areas"."new_area", "areas"."actions") AS "next"
  FROM "roles"
  JOIN "areas" ON "areas"."id" = "roles"."id"
  GROUP BY "roles"."id", "roles"."statement"
)
UPDATE "organization_roles"
SET "permission" = "mapped"."next"::text
FROM "mapped"
WHERE "organization_roles"."id" = "mapped"."id"
  AND "mapped"."next" <> "mapped"."statement";
