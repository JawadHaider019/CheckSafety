// Privacy rules (RLS) acceptance tests — Developer Scope section 4 and the acceptance checklist
// ("Privacy rules (RLS) … verified", "Agency admin cannot see staff sessions or client vaults").
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createTestDb, createAuthUser, as, admin } from "./harness.mjs";

let db;
let alice; // worker
let bob; // another worker
let agencyAdmin; // agency admin whose staff seat is alice
let aliceToken;
let aliceSession;

const denied = (promise) => assert.rejects(promise, /permission denied/i);

before(async () => {
  db = await createTestDb();
  alice = await createAuthUser(db, {
    true_mobile_number: "+447700900001",
    emergency_peer_contact: "+447700900002",
    country_code: "gb",
  });
  bob = await createAuthUser(db, { country_code: "US" });
  agencyAdmin = await createAuthUser(db, {});
  await admin(db, `update public."User" set "Is_Agency_Admin" = 'yes' where id = $1`, [agencyAdmin]);
  await admin(db, `update public."User" set "Parent_Agency_ID" = $1 where id = $2`, [agencyAdmin, alice]);

  aliceToken = (
    await admin(
      db,
      `insert into public."Trusted_Client_Token" ("Provider_ID", "Client_Alias_Name", "Verify_Link_Token_Hash")
       values ($1, 'Flat viewing J.M.', 'secret-link-hash') returning id`,
      [alice]
    )
  ).rows[0].id;
  aliceSession = (
    await admin(
      db,
      `insert into public."Active_Session"
         ("Provider_ID", "Client_ID", "Appointment_Address", "Countdown_Duration_Mins", "Session_Status",
          "Secret_Safe_Code", "Silent_Duress_Code", "Timer_Job_ID")
       values ($1, $2, '1 High St', 60, 'RUNNING', 'scrypt$safe', 'scrypt$duress', 'job-1') returning id`,
      [alice, aliceToken]
    )
  ).rows[0].id;
  await admin(
    db,
    `insert into public."Client_Phone_Vault" ("Provider_ID", "Client_ID", "Session_ID", "Encrypted_Phone")
     values ($1, $2, $3, 'v1:ciphertext')`,
    [alice, aliceToken, aliceSession]
  );
  await admin(db, `insert into public."Global_Safety_Hash" ("Hashed_Identifier", "Incident_Category") values ('h1', 'x')`);
  await admin(db, `insert into public."Alert_Log" ("Session_ID", "Provider_ID", "Event", "Channel", "Result") values ($1, $2, 'TIMER_STARTED', 'APP', 'OK')`, [aliceSession, alice]);
  await admin(
    db,
    `insert into public."User_Proxy_Numbers" ("User_ID", "Twilio_Number", "Country_Code", "Assigned_Order") values ($1, '+447700900100', 'GB', 1)`,
    [alice]
  );
});

test("sign-up creates the User row from metadata with safe defaults", async () => {
  const { rows } = await admin(db, `select * from public."User" where id = $1`, [alice]);
  const u = rows[0];
  assert.equal(u.True_Mobile_Number, "+447700900001");
  assert.equal(u.Emergency_Peer_Contact, "+447700900002");
  assert.equal(u.Country_Code, "GB");
  assert.equal(u.Current_Subscription_Tier, 0);
  assert.equal(u.Available_Verification_Tokens, 0);
  assert.equal(u.Account_Billing_Status, "ACTIVE");
});

test("sign-up ignores privilege fields smuggled into metadata, and unknown countries fall back to GB", async () => {
  const sneaky = await createAuthUser(db, {
    country_code: "FR",
    Is_Agency_Admin: "yes",
    Current_Subscription_Tier: 3,
    Available_Verification_Tokens: 999,
  });
  const { rows } = await admin(db, `select * from public."User" where id = $1`, [sneaky]);
  assert.equal(rows[0].Is_Agency_Admin, "no");
  assert.equal(rows[0].Current_Subscription_Tier, 0);
  assert.equal(rows[0].Available_Verification_Tokens, 0);
  assert.equal(rows[0].Country_Code, "GB");
});

test("User: each user sees only their own record", async () => {
  const rows = await as(db, "authenticated", alice, async () => (await db.query(`select id from public."User"`)).rows);
  assert.deepEqual(rows.map((r) => r.id), [alice]);
});

test("User: anonymous visitors see nothing", async () => {
  await as(db, "anon", null, () => denied(db.query(`select id from public."User"`)));
});

test("User: the SOS token hash is never readable from the app", async () => {
  await as(db, "authenticated", alice, () => denied(db.query(`select "SOS_Token_Hash" from public."User"`)));
});

test("User: a user can edit their own contact numbers", async () => {
  await as(db, "authenticated", alice, () =>
    db.query(`update public."User" set "Emergency_Peer_Contact" = '+447700900003' where id = $1`, [alice])
  );
  const { rows } = await admin(db, `select "Emergency_Peer_Contact" from public."User" where id = $1`, [alice]);
  assert.equal(rows[0].Emergency_Peer_Contact, "+447700900003");
});

test("User: a user cannot change another user's record", async () => {
  await as(db, "authenticated", alice, () =>
    db.query(`update public."User" set "Emergency_Peer_Contact" = '+10000000000' where id = $1`, [bob])
  );
  const { rows } = await admin(db, `select "Emergency_Peer_Contact" from public."User" where id = $1`, [bob]);
  assert.equal(rows[0].Emergency_Peer_Contact, null);
});

for (const [field, value] of [
  ["Current_Subscription_Tier", 3],
  ["Available_Verification_Tokens", 500],
  ["Account_Billing_Status", "'ACTIVE'"],
  ["Is_Agency_Admin", "'yes'"],
  ["Parent_Agency_ID", "null"],
  ["Country_Code", "'US'"],
]) {
  test(`User: a user cannot change their own ${field}`, async () => {
    await as(db, "authenticated", alice, () =>
      denied(db.query(`update public."User" set "${field}" = ${value} where id = $1`, [alice]))
    );
  });
}

test("User: users cannot create or delete User rows", async () => {
  await as(db, "authenticated", alice, async () => {
    await denied(db.query(`insert into public."User" (id) values (gen_random_uuid())`));
    await denied(db.query(`delete from public."User" where id = $1`, [alice]));
  });
});

test("Trusted_Client_Token: owner only", async () => {
  const own = await as(db, "authenticated", alice, async () => (await db.query(`select id from public."Trusted_Client_Token"`)).rows);
  assert.equal(own.length, 1);
  const other = await as(db, "authenticated", bob, async () => (await db.query(`select id from public."Trusted_Client_Token"`)).rows);
  assert.equal(other.length, 0);
});

test("Trusted_Client_Token: owner can rename the alias but not change verification status", async () => {
  await as(db, "authenticated", alice, async () => {
    await db.query(`update public."Trusted_Client_Token" set "Client_Alias_Name" = 'Renamed' where id = $1`, [aliceToken]);
    await denied(db.query(`update public."Trusted_Client_Token" set "Global_Verify_Status" = 'ACTIVE' where id = $1`, [aliceToken]));
    await denied(db.query(`update public."Trusted_Client_Token" set "Link_Used_Status" = 'UNUSED' where id = $1`, [aliceToken]));
    await denied(db.query(`insert into public."Trusted_Client_Token" ("Provider_ID", "Client_Alias_Name") values ($1, 'x')`, [alice]));
    await denied(db.query(`select "Verify_Link_Token_Hash" from public."Trusted_Client_Token"`));
  });
});

test("Active_Session: owner can read their session, without code hashes or job IDs", async () => {
  const rows = await as(db, "authenticated", alice, async () =>
    (await db.query(`select id, "Session_Status", "Appointment_Address" from public."Active_Session"`)).rows
  );
  assert.equal(rows.length, 1);
  await as(db, "authenticated", alice, async () => {
    await denied(db.query(`select "Secret_Safe_Code" from public."Active_Session"`));
    await denied(db.query(`select "Silent_Duress_Code" from public."Active_Session"`));
    await denied(db.query(`select "Timer_Job_ID" from public."Active_Session"`));
  });
});

test("Active_Session: the app cannot start, change or delete sessions directly (server only)", async () => {
  await as(db, "authenticated", alice, async () => {
    await denied(db.query(`update public."Active_Session" set "Session_Status" = 'Closed Safely' where id = $1`, [aliceSession]));
    await denied(db.query(`delete from public."Active_Session" where id = $1`, [aliceSession]));
    await denied(
      db.query(
        `insert into public."Active_Session" ("Provider_ID", "Appointment_Address", "Countdown_Duration_Mins", "Secret_Safe_Code", "Silent_Duress_Code")
         values ($1, 'x', 60, 'a', 'b')`,
        [alice]
      )
    );
  });
});

test("Agency admin cannot see staff sessions or client vaults", async () => {
  await as(db, "authenticated", agencyAdmin, async () => {
    assert.equal((await db.query(`select id from public."Active_Session"`)).rows.length, 0);
    assert.equal((await db.query(`select id from public."Trusted_Client_Token"`)).rows.length, 0);
    assert.equal((await db.query(`select id from public."User"`)).rows.length, 1); // only their own record
    await denied(db.query(`select id from public."Client_Phone_Vault"`));
  });
});

for (const table of ["Global_Safety_Hash", "Client_Phone_Vault", "Alert_Log", "Twilio_Record"]) {
  test(`${table}: no access from the app at all (server only)`, async () => {
    for (const [role, uid] of [["authenticated", alice], ["anon", null]]) {
      await as(db, role, uid, async () => {
        await denied(db.query(`select * from public."${table}"`));
        await denied(db.query(`delete from public."${table}"`));
      });
    }
  });
}

test("User_Proxy_Numbers: users read only their own numbers and cannot assign numbers", async () => {
  assert.equal(
    (await as(db, "authenticated", alice, async () => (await db.query(`select id from public."User_Proxy_Numbers"`)).rows)).length,
    1
  );
  assert.equal(
    (await as(db, "authenticated", bob, async () => (await db.query(`select id from public."User_Proxy_Numbers"`)).rows)).length,
    0
  );
  await as(db, "authenticated", bob, () =>
    denied(
      db.query(
        `insert into public."User_Proxy_Numbers" ("User_ID", "Twilio_Number", "Country_Code", "Assigned_Order") values ($1, '+15550000000', 'US', 1)`,
        [bob]
      )
    )
  );
});

test("App_Settings: public read for the landing page, no app writes", async () => {
  const rows = await as(db, "anon", null, async () => (await db.query(`select core_price_gbp from public."App_Settings"`)).rows);
  assert.equal(Number(rows[0].core_price_gbp), 29);
  await as(db, "authenticated", alice, () => denied(db.query(`update public."App_Settings" set core_price_gbp = 1`)));
});

test("a worker can only have one live session at a time", async () => {
  await assert.rejects(
    admin(
      db,
      `insert into public."Active_Session" ("Provider_ID", "Appointment_Address", "Countdown_Duration_Mins", "Session_Status", "Secret_Safe_Code", "Silent_Duress_Code")
       values ($1, 'second', 60, 'RUNNING', 'a', 'b')`,
      [alice]
    ),
    /session_one_live_per_worker/
  );
});

test("session duration is limited to 15 minutes – 4 hours", async () => {
  for (const mins of [14, 241]) {
    await assert.rejects(
      admin(
        db,
        `insert into public."Active_Session" ("Provider_ID", "Appointment_Address", "Countdown_Duration_Mins", "Secret_Safe_Code", "Silent_Duress_Code")
         values ($1, 'x', $2, 'a', 'b')`,
        [bob, mins]
      ),
      /check constraint/
    );
  }
});
