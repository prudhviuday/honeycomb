import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { recordedQrScanVerifier } from "../supabase/functions/_shared/verification/verifiers/recorded-qr-scan.ts";

const campaignId = "00000000-0000-0000-0000-000000000001";
const userId = "00000000-0000-0000-0000-000000000002";
const legacyTask = "00000000-0000-0000-0000-000000000003";
const configuredTask = "00000000-0000-0000-0000-000000000004";
const wrongQr = "00000000-0000-0000-0000-000000000005";
const eligibleQr = "00000000-0000-0000-0000-000000000006";
const expectedVenue = "00000000-0000-0000-0000-000000000007";
const secondTask = "00000000-0000-0000-0000-000000000008";
const task = { campaign_id: campaignId, verification_config: { venue_id: expectedVenue } };

function verifierClient(readScan, readQr) {
  return {
    from(table) {
      const filters = {};
      const query = {
        select: () => query,
        eq(column, value) {
          filters[column] = value;
          return query;
        },
        async maybeSingle() {
          return { data: await (table === "scans" ? readScan(filters) : readQr(filters)) };
        },
      };
      assert.ok(table === "scans" || table === "qr_codes");
      return query;
    },
  };
}

test("the QR verifier restricts evidence to accepted scans by the campaign member", async () => {
  const admin = verifierClient((filters) => {
    assert.deepEqual(filters, { id: eligibleQr, campaign_id: campaignId, user_id: userId, status: "accepted", accepted_by_scan_rpc: true });
    return null;
  }, () => assert.fail("A rejected scan must not reach the QR lookup"));
  const missing = await recordedQrScanVerifier({ admin, userId, task });
  assert.equal(missing.status, 400);
  const result = await recordedQrScanVerifier({ admin, userId, task, scanId: eligibleQr });
  assert.equal(result.verified, false);
});

async function migration(name) {
  return readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
}

test("exact scan evidence can advance multiple tasks and can be retried without a second award", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${userId}'::uuid $$;
      CREATE TABLE campaigns (id uuid PRIMARY KEY, active boolean, movie_id uuid);
      CREATE TABLE movies (id uuid PRIMARY KEY, active boolean);
      CREATE TABLE campaign_users (id uuid DEFAULT gen_random_uuid(), campaign_id uuid, user_id uuid,
        status text DEFAULT 'active', points_balance integer DEFAULT 0, last_activity_at timestamptz);
      CREATE TABLE qr_codes (id uuid PRIMARY KEY, campaign_id uuid, short_code text, public_code text,
        code_hash text, is_active boolean DEFAULT true, starts_at timestamptz, expires_at timestamptz,
        max_uses integer, use_count integer DEFAULT 0, interaction_source_id uuid, purpose text,
        inviter_user_id uuid, referral_code text, hunt_id uuid, venue_id uuid, qr_type text);
      CREATE TABLE interaction_sources (id uuid, campaign_id uuid, is_active boolean,
        name text, source_type text, location_id uuid, points integer);
      CREATE TABLE scans (id uuid DEFAULT gen_random_uuid(), campaign_id uuid, user_id uuid, qr_id uuid,
        interaction_source_id uuid, location_id uuid, status text, scanned_at timestamptz DEFAULT now());
      ALTER TABLE scans ENABLE ROW LEVEL SECURITY;
      GRANT SELECT, INSERT, UPDATE, DELETE ON scans TO authenticated;
      CREATE POLICY legacy_scan_access ON scans TO authenticated USING (true) WITH CHECK (true);
      CREATE TABLE referrals (campaign_id uuid, referrer_user_id uuid, referred_user_id uuid,
        referral_code text, status text);
      CREATE TABLE point_transactions (id uuid DEFAULT gen_random_uuid(), campaign_id uuid,
        user_id uuid, amount integer, source_type text, source_id uuid, description text);
      CREATE TABLE missions (id uuid PRIMARY KEY, campaign_id uuid, is_active boolean DEFAULT true,
        mission_type text, starts_at timestamptz, ends_at timestamptz, target_value integer DEFAULT 1,
        name text DEFAULT 'QR task', reward_points integer DEFAULT 0, reward_entries integer DEFAULT 0,
        progress_mode text DEFAULT 'event_count', progress_event_type_id smallint);
      CREATE TABLE mission_progress (mission_id uuid, user_id uuid, progress integer, completed boolean,
        completed_at timestamptz, PRIMARY KEY (mission_id, user_id));
      CREATE TABLE activity_event_types (id smallint PRIMARY KEY, code text UNIQUE,
        description text, is_important boolean);
      CREATE TABLE activity_events (id uuid DEFAULT gen_random_uuid(),
        activity_number integer GENERATED ALWAYS AS IDENTITY, campaign_id uuid, user_id uuid,
        event_type text, event_type_id smallint, entity_type text, entity_id uuid, metadata jsonb,
        location_id uuid, interaction_source_id uuid, event_key text, origin text);
      CREATE UNIQUE INDEX activity_event_key ON activity_events (event_key) WHERE event_key IS NOT NULL;
      CREATE TABLE reward_entries (id uuid DEFAULT gen_random_uuid(), campaign_id uuid, user_id uuid,
        source_type text, source_id uuid, entry_count integer);
    `);
    await db.exec(await migration("20261018180000_movie_first_scan_bonus.sql"));
    await db.exec("REVOKE EXECUTE ON FUNCTION public.process_scan(uuid, text) FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.process_scan(uuid, text) TO authenticated;");
    await db.exec(await migration("20261019130000_configurable_task_verification.sql"));
    const routing = await migration("20261227090000_route_configured_qr_tasks_through_verifier.sql");
    await db.exec(routing);
    await db.exec(routing);
    const scanEvidence = await migration("20261227140000_return_accepted_scan_id_for_task_verification.sql");
    await db.exec(scanEvidence);
    await db.exec(scanEvidence);
    const { rows: [grants] } = await db.query(`
      SELECT has_function_privilege('anon', 'public.process_scan(uuid,text)', 'EXECUTE') AS anon_can_scan,
             has_function_privilege('authenticated', 'public.process_scan(uuid,text)', 'EXECUTE') AS member_can_scan
    `);
    assert.deepEqual(grants, { anon_can_scan: false, member_can_scan: true });

    await db.exec(`
      INSERT INTO campaigns (id, active) VALUES ('${campaignId}', true);
      INSERT INTO campaign_users (campaign_id, user_id) VALUES ('${campaignId}', '${userId}');
      INSERT INTO missions (id, campaign_id, mission_type, reward_points)
        VALUES ('${legacyTask}', '${campaignId}', 'scan_count', 5);
      INSERT INTO missions (id, campaign_id, mission_type, reward_points, reward_entries,
        verification_action, progress_event_type_id)
        SELECT '${configuredTask}', '${campaignId}', 'scan_count', 30, 2, 'recorded_qr_scan', id
        FROM activity_event_types WHERE code = 'qr_scan_task_verified';
      INSERT INTO missions (id, campaign_id, mission_type, reward_points, verification_action, progress_event_type_id)
        SELECT '${secondTask}', '${campaignId}', 'scan_count', 8, 'recorded_qr_scan', id
        FROM activity_event_types WHERE code = 'qr_scan_task_verified';
      INSERT INTO qr_codes (id, campaign_id, short_code, purpose, hunt_id, venue_id, max_uses) VALUES
        ('${wrongQr}', '${campaignId}', 'WRONG', 'general', NULL, NULL, NULL),
        ('${eligibleQr}', '${campaignId}', 'RIGHT', 'hunt_location', '${configuredTask}', '${expectedVenue}', 1);
    `);
    const readFirst = async (sql, args) => (await db.query(sql, args)).rows[0];
    const scan = async (code) => (await readFirst("SELECT public.process_scan($1, $2) AS result", [campaignId, code])).result;
    const progress = () => readFirst("SELECT progress, completed FROM mission_progress WHERE mission_id = $1", [configuredTask]);
    const admin = verifierClient((filters) => readFirst(`
      SELECT * FROM scans WHERE id = $1 AND campaign_id = $2 AND user_id = $3 AND status = $4 AND accepted_by_scan_rpc = $5
    `, [filters.id, filters.campaign_id, filters.user_id, filters.status, filters.accepted_by_scan_rpc]),
    (filters) => readFirst("SELECT * FROM qr_codes WHERE id = $1 AND campaign_id = $2", [filters.id, filters.campaign_id]));

    await db.exec("SET ROLE authenticated");
    try {
      await assert.rejects(
        db.query("INSERT INTO scans (id, accepted_by_scan_rpc) VALUES ($1, true)", [expectedVenue]),
        { code: "42501" },
      );
      await db.query("INSERT INTO scans (id, campaign_id, user_id, qr_id, status) VALUES ($1, $2, $3, $4, 'accepted')",
        [expectedVenue, campaignId, userId, eligibleQr]);
      await assert.rejects(db.query("UPDATE scans SET accepted_by_scan_rpc = true WHERE id = $1", [expectedVenue]),
        { code: "42501" });
      const untrusted = await recordedQrScanVerifier({ admin, userId, task, scanId: expectedVenue });
      assert.equal(untrusted.verified, false);
      await db.query("DELETE FROM scans WHERE id = $1", [expectedVenue]);
    } finally {
      await db.exec("RESET ROLE");
    }

    assert.equal((await scan("UNKNOWN")).scanId, undefined);
    const wrong = await scan("WRONG");
    const right = await scan("RIGHT");
    assert.equal(wrong.pointsAwarded, 15);
    assert.equal(right.pointsAwarded, 10);
    assert.ok(wrong.scanId && right.scanId && wrong.scanId !== right.scanId);
    assert.equal(await progress(), undefined);

    const rejected = await recordedQrScanVerifier({ admin, userId, task, scanId: wrong.scanId });
    assert.equal(rejected.verified, false, "A different matching scan must not be substituted");
    const otherFan = await recordedQrScanVerifier({ admin, userId: expectedVenue, task, scanId: right.scanId });
    assert.equal(otherFan.verified, false);
    const otherCampaign = await recordedQrScanVerifier({
      admin, userId, task: { ...task, campaign_id: expectedVenue }, scanId: right.scanId,
    });
    assert.equal(otherCampaign.verified, false);

    const retry = await scan("RIGHT");
    assert.equal(retry.success, false);
    assert.equal(retry.pointsAwarded, 0);
    assert.equal(retry.scanId, right.scanId, "An accepted use stays retryable after the QR runs out");
    const { verified, evidence } = await recordedQrScanVerifier({ admin, userId, task, scanId: retry.scanId });
    assert.equal(verified, true);
    assert.equal(evidence.idempotencyKey, right.scanId);
    const record = async (missionId) => (await readFirst(`
      SELECT public.record_verified_task_activity(
        $1, $2, (SELECT id FROM activity_event_types WHERE code = 'qr_scan_task_verified'),
        $3, $4, $5, $6::jsonb
      ) AS result
    `, [missionId, userId, "task-verification:" + missionId + ":" + userId + ":" + evidence.idempotencyKey,
      evidence.entityType, evidence.entityId, JSON.stringify(evidence.metadata)])).result;
    assert.equal((await record(configuredTask)).completed, true);
    assert.equal((await record(secondTask)).completed, true);
    assert.equal((await record(configuredTask)).duplicate, true);
    assert.equal((await record(secondTask)).duplicate, true);

    const awards = await readFirst(`
      SELECT (SELECT sum(amount)::int FROM point_transactions WHERE source_id = $1) AS task_points,
             (SELECT count(*)::int FROM point_transactions WHERE source_id = $1) AS grants,
             (SELECT sum(entry_count)::int FROM reward_entries WHERE source_id = $1) AS entries,
             (SELECT points_balance FROM campaign_users WHERE user_id = $2) AS balance
    `, [configuredTask, userId]);
    assert.deepEqual(awards, { task_points: 30, grants: 1, entries: 2, balance: 63 });
  } finally {
    await db.close();
  }
});
