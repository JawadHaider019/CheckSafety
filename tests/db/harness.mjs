// Runs the real migrations in PGlite (Postgres compiled to WebAssembly) with a minimal stand-in for the parts of
// Supabase the migrations rely on: the anon/authenticated/service_role roles, Supabase's default table grants,
// auth.users and auth.uid(). This lets the RLS rules be tested without Docker or a Supabase project.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../supabase/migrations");

const SUPABASE_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;

  -- Supabase grants these by default on everything created in public; the migrations must revoke what they don't want.
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

  create schema auth;
  grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text,
    raw_user_meta_data jsonb
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant execute on function auth.uid() to anon, authenticated, service_role;
`;

export async function createTestDb() {
  const db = new PGlite();
  await db.exec(SUPABASE_STUB);
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    await db.exec(await readFile(path.join(MIGRATIONS_DIR, file), "utf8"));
  }
  return db;
}

/** Creates an auth user (which fires the sign-up trigger) and returns its id. Runs as the superuser. */
export async function createAuthUser(db, meta = {}) {
  await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false);");
  const { rows } = await db.query(
    "insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id",
    [`${Math.random().toString(36).slice(2)}@example.test`, meta]
  );
  return rows[0].id;
}

/** Runs fn as the given role, optionally as a specific signed-in user, then switches back to the superuser. */
export async function as(db, role, userId, fn) {
  await db.exec(`select set_config('request.jwt.claim.sub', '${userId ?? ""}', false); set role ${role};`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false);");
  }
}

/** Runs a statement as superuser (stands in for the server's service-role writes in test setup). */
export async function admin(db, sql, params = []) {
  await db.exec("reset role;");
  return db.query(sql, params);
}
