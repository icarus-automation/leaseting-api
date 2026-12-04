-- Verifying shift cash moved to its own permission (src/core/auth/permission-splits.fixture.ts):
--   parking:confirm_shift -> parking_shifts:verify
-- Every custom role that could confirm a shift can verify one. System roles (owner, admin,
-- member) live in code and need nothing here: owner and admin hold every code, and member
-- never held parking:confirm_shift.
--
-- Additive: the old action stays in the statement, so an API rolled back to the previous
-- image still reads it. The current API ignores codes outside its catalog, and saving the
-- role from the app rewrites the statement without it.
--
-- Idempotent: a role that already holds parking_shifts:verify is left as it is, so this is
-- safe through `prisma migrate deploy` and safe to re-run by hand. organization_roles has no
-- row-level security, so the owner role sees every row. A statement that is not a JSON
-- object grants nothing in the app and is skipped.

WITH "roles" AS MATERIALIZED (
  SELECT "id", "permission"::jsonb AS "statement"
  FROM "organization_roles"
  WHERE "permission" IS JSON OBJECT
),
"mapped" AS (
  SELECT
    "roles"."id",
    "roles"."statement",
    "roles"."statement" || jsonb_build_object(
      'parking_shifts',
      (
        SELECT jsonb_agg(DISTINCT "combined"."action" ORDER BY "combined"."action")
        FROM (
          SELECT jsonb_array_elements_text(
            CASE
              WHEN jsonb_typeof("roles"."statement" -> 'parking_shifts') = 'array'
                THEN "roles"."statement" -> 'parking_shifts'
              ELSE '[]'::jsonb
            END
          )
          UNION
          SELECT 'verify'
        ) AS "combined" ("action")
      )
    ) AS "next"
  FROM "roles"
  WHERE jsonb_typeof("roles"."statement" -> 'parking') = 'array'
    AND ("roles"."statement" -> 'parking') ? 'confirm_shift'
)
UPDATE "organization_roles"
SET "permission" = "mapped"."next"::text
FROM "mapped"
WHERE "organization_roles"."id" = "mapped"."id"
  AND "mapped"."next" <> "mapped"."statement";
