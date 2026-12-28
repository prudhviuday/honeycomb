import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { recordedQrScanVerifier } from "../supabase/functions/_shared/verification/verifiers/recorded-qr-scan.ts";
import { buildMapFeatures } from "../src/modules/maps/logic/mapData.ts";

const campaignId = "00000000-0000-0000-0000-000000000001";
const userId = "00000000-0000-0000-0000-000000000002";
const legacyTask = "00000000-0000-0000-0000-000000000003";
const configuredTask = "00000000-0000-0000-0000-000000000004";
const wrongQr = "00000000-0000-0000-0000-000000000005";
const eligibleQr = "00000000-0000-0000-0000-000000000006";
const expectedVenue = "00000000-0000-0000-0000-000000000007";
const secondTask = "00000000-0000-0000-0000-000000000008";
const task = { campaign_id: campaignId, verification_config: { venue_id: expectedVenue } };

function verifierClient(readScan, readQr, readLocation = () => null) {
  const readers = { scans: readScan, qr_codes: readQr, locations: readLocation };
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
          return { data: await readers[table](filters) };
        },
      };
      assert.ok(readers[table]);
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

test("Supabase migration versions are unique", async () => {
  const files = await readdir(new URL("../supabase/migrations/", import.meta.url));
  const versions = files.filter(name => name.endsWith(".sql")).map(name => name.split("_")[0]);
  assert.equal(new Set(versions).size, versions.length);
});

test("campaign scan, quiz, trailer and referral rewards use distinct verified evidence and safe retries", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$
        SELECT coalesce(nullif(current_setting('test.user', true), ''), '${userId}')::uuid
      $$;
      CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE TABLE campaigns (id uuid PRIMARY KEY, active boolean, movie_id uuid);
      CREATE TABLE movies (id uuid PRIMARY KEY, active boolean, trailer_url text);
      CREATE TABLE campaign_users (id uuid DEFAULT gen_random_uuid(), campaign_id uuid, user_id uuid,
        status text DEFAULT 'active', points_balance integer DEFAULT 0, last_activity_at timestamptz,
        UNIQUE (campaign_id,user_id));
      CREATE TABLE qr_codes (id uuid PRIMARY KEY, campaign_id uuid, short_code text, public_code text,
        code_hash text, is_active boolean DEFAULT true, starts_at timestamptz, expires_at timestamptz,
        max_uses integer, use_count integer DEFAULT 0, interaction_source_id uuid, purpose text,
        inviter_user_id uuid, referral_code text, hunt_id uuid, venue_id uuid, qr_type text);
      CREATE TABLE interaction_sources (id uuid, campaign_id uuid, is_active boolean,
        name text, source_type text, location_id uuid, points integer);
      CREATE TABLE locations (id uuid PRIMARY KEY, campaign_id uuid, category text, is_active boolean);
      CREATE TABLE scans (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), campaign_id uuid, user_id uuid, qr_id uuid,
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
      ALTER TABLE missions ADD COLUMN description text;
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
    const routing = await migration("20261227090002_route_configured_qr_tasks_through_verifier.sql");
    await db.exec(routing);
    await db.exec(routing);
    const scanEvidence = await migration("20261227140000_return_accepted_scan_id_for_task_verification.sql");
    await db.exec(scanEvidence);
    await db.exec(scanEvidence);
    await db.exec(await migration("20261227150000_vendor_hunts_and_vr_booth_qrs.sql"));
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
    (filters) => readFirst("SELECT * FROM qr_codes WHERE id = $1 AND campaign_id = $2", [filters.id, filters.campaign_id]),
    (filters) => readFirst("SELECT id FROM locations WHERE id = $1 AND campaign_id = $2 AND is_active = $3 AND category = $4",
      [filters.id, filters.campaign_id, filters.is_active, filters.category]));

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
    const record = async (missionId, proof = evidence) => (await readFirst(`
      SELECT public.record_verified_task_activity(
        $1, $2, (SELECT id FROM activity_event_types WHERE code = 'qr_scan_task_verified'),
        $3, $4, $5, $6::jsonb
      ) AS result
    `, [missionId, userId, "task-verification:" + missionId + ":" + userId + ":" + proof.idempotencyKey,
      proof.entityType, proof.entityId, JSON.stringify(proof.metadata)])).result;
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

    const uuid = (number) => "00000000-0000-0000-0000-" + String(number).padStart(12, "0");
    const [vendorTask, vrTask, vendorA, vendorB, vendorC, mall, boothSource] = [21, 22, 31, 32, 33, 41, 42].map(uuid);
    await db.exec(`
      INSERT INTO qr_vendors (id, name) VALUES ('${vendorA}', 'Chain A'), ('${vendorB}', 'Shop B'), ('${vendorC}', 'Cafe C');
      INSERT INTO missions (id, campaign_id, mission_type, target_value, reward_points, progress_mode,
        verification_action, progress_event_type_id)
      SELECT tasks.id, '${campaignId}', 'qr_scan_task_verified', target, points, mode, 'recorded_qr_scan', event.id
      FROM (VALUES ('${vendorTask}'::uuid, 3, 18, 'distinct_entities'), ('${vrTask}'::uuid, 1, 25, 'event_count')) AS tasks(id, target, points, mode)
      CROSS JOIN activity_event_types event WHERE event.code = 'qr_scan_task_verified';
      INSERT INTO locations VALUES ('${mall}', '${campaignId}', 'mall', true);
      INSERT INTO interaction_sources VALUES ('${boothSource}', '${campaignId}', true, 'Movie VR booth', 'location', '${mall}', 0);
      INSERT INTO qr_codes (id, campaign_id, short_code, purpose, vendor_id, interaction_source_id) VALUES
        ('${uuid(51)}', '${campaignId}', 'VENDORA1', 'vendor', '${vendorA}', NULL),
        ('${uuid(52)}', '${campaignId}', 'VENDORA2', 'vendor', '${vendorA}', NULL),
        ('${uuid(53)}', '${campaignId}', 'VENDORB', 'vendor', '${vendorB}', NULL),
        ('${uuid(54)}', '${campaignId}', 'VENDORC', 'vendor', '${vendorC}', NULL),
        ('${uuid(55)}', '${campaignId}', 'MALL', 'mall', NULL, '${boothSource}'),
        ('${uuid(56)}', '${campaignId}', 'VR', 'mall', NULL, '${boothSource}'),
        ('${uuid(57)}', '${campaignId}', 'VRUNMAPPED', 'mall', NULL, NULL);
    `);
    const verifyScan = (result, settings) => recordedQrScanVerifier({ admin, userId, task: {
      campaign_id: campaignId, ...settings,
    }, scanId: result.scanId });
    const vendorSettings = { progress_mode: "distinct_entities", verification_config: { kind: "vendor_hunt" } };
    const vendorFirst = await scan("VENDORA1");
    await db.query("UPDATE qr_codes SET vendor_id = $1 WHERE id = $2", [vendorB, uuid(51)]);
    const firstProof = (await verifyScan(vendorFirst, vendorSettings)).evidence;
    assert.equal(firstProof.entityId, vendorA, "Accepted scans retain the original vendor");
    assert.equal((await record(vendorTask, firstProof)).progress, 1);
    const sameVendor = (await verifyScan(await scan("VENDORA2"), vendorSettings)).evidence;
    assert.equal((await record(vendorTask, sameVendor)).duplicate, true);
    assert.equal((await record(vendorTask, (await verifyScan(await scan("VENDORB"), vendorSettings)).evidence)).progress, 2);
    const third = (await verifyScan(await scan("VENDORC"), vendorSettings)).evidence;
    assert.equal((await record(vendorTask, third)).completed, true);
    assert.equal((await record(vendorTask, third)).duplicate, true);
    const vrSettings = { target_value: 1, verification_config: { kind: "vr_booth", qr_ids: [uuid(56), uuid(57)] } };
    assert.equal((await verifyScan(await scan("MALL"), vrSettings)).verified, false);
    assert.equal((await verifyScan(await scan("VRUNMAPPED"), vrSettings)).verified, false);
    const booth = (await verifyScan(await scan("VR"), vrSettings)).evidence;
    assert.equal((await record(vrTask, booth)).completed, true);
    assert.equal((await record(vrTask, booth)).duplicate, true);

    // Use the installed predecessor definition to exercise the migration boundary.
    const predecessor = await migration("20261018190000_numbered_activity_task_engine.sql");
    await db.exec(predecessor.match(/create or replace function public\.record_qr_landing_event\([\s\S]*?\$function\$;/i)[0]);
    await db.exec(await migration("20261227160000_verified_campaign_activities.sql"));
    await db.exec(await migration("20261227170000_campaign_trailer_and_quiz_actions.sql"));
    const landing = await readFirst("SELECT pg_get_functiondef('public.record_qr_landing_event(text,text,uuid)'::regprocedure) AS definition");
    assert.doesNotMatch(landing.definition, /referral-qualified:/, "The old join-only reward path is disabled");
    const [movie, invite, quizTask, trailerTask, referralTask, firstFan, secondFan, thirdFan] =
      [61, 62, 63, 64, 65, 71, 72, 73].map(uuid);
    await db.exec(`
      INSERT INTO movies VALUES ('${movie}', true, 'https://video.example/trailer.mp4');
      UPDATE campaigns SET movie_id = '${movie}' WHERE id = '${campaignId}';
      INSERT INTO qr_codes (id,campaign_id,public_code,purpose,inviter_user_id,referral_code)
      VALUES ('${invite}','${campaignId}','INVITE','friend_invite','${userId}','FRIEND');
      INSERT INTO missions (id,campaign_id,mission_type,target_value,reward_points,progress_mode,
        verification_action,progress_event_type_id,verification_config)
      SELECT t.id,'${campaignId}',e.code,t.target,t.points,t.mode,t.action,e.id,t.config
      FROM (VALUES
        ('${quizTask}'::uuid,'quiz_submission_verified',1,10,'event_count','movie_quiz','{}'::jsonb),
        ('${trailerTask}'::uuid,'trailer_watch_verified',1,12,'event_count','trailer_watch','{"watch_seconds":10}'::jsonb),
        ('${referralTask}'::uuid,'engaged_referral_verified',3,40,'distinct_entities','engaged_referral','{}'::jsonb)
      ) AS t(id,event_code,target,points,mode,action,config)
      JOIN activity_event_types e ON e.code = t.event_code;
      INSERT INTO campaign_quiz_settings VALUES
        ('${quizTask}', '[{"prompt":"Pick B","options":["A","B"],"correct_option":1}]', 1, 2);
    `);
    const asFan = (id) => db.query("SELECT set_config('test.user',$1,false)", [id]);
    const join = () => readFirst("SELECT public.join_movie_from_invite($1,'INVITE') AS result", [campaignId]);
    const counts = async () => (await readFirst("SELECT public.get_engaged_referral_counts($1) AS result", [campaignId])).result;
    const interact = async (id, action, payload = {}) => (await readFirst(
      "SELECT public.run_campaign_activity($1,$2,$3::jsonb) AS result", [id, action, JSON.stringify(payload)],
    )).result;
    assert.equal((await join()).result, null, "Self-attribution is rejected");
    for (const fan of [firstFan, secondFan, thirdFan]) {
      await asFan(fan);
      assert.equal((await join()).result.user_id, fan);
      await join();
    }
    await asFan(userId);
    assert.deepEqual(await counts(), { joined: 3, qualified: 0 });

    await asFan(firstFan);
    const openedQuiz = await interact(quizTask, "open");
    assert.deepEqual(openedQuiz.questions, [{ prompt: "Pick B", options: ["A", "B"] }]);
    const wrongAnswer = { answers: [0], attempt_id: uuid(81) };
    assert.deepEqual(await interact(quizTask, "submit", wrongAnswer), { completed: false, score: 0, attemptsLeft: 1 });
    assert.equal((await interact(quizTask, "submit", wrongAnswer)).attemptsLeft, 1);
    const rightAnswer = { answers: [1], attempt_id: uuid(82) };
    assert.equal((await interact(quizTask, "submit", rightAnswer)).completed, true);
    assert.equal((await interact(quizTask, "submit", rightAnswer)).completed, true);
    await asFan(userId);
    assert.deepEqual(await counts(), { joined: 3, qualified: 1 });

    await asFan(secondFan);
    assert.equal((await interact(trailerTask, "open")).threshold, 10);
    await interact(trailerTask, "start");
    assert.equal((await interact(trailerTask, "tick", { position: 50 })).resync, true);
    for (const position of [5, 10]) {
      await db.query("UPDATE campaign_activity_sessions SET last_tick = clock_timestamp() - interval '6 seconds' WHERE task_id = $1 AND user_id = $2", [trailerTask, secondFan]);
      const checkpoint = await interact(trailerTask, "tick", { position });
      assert.equal(checkpoint.completed, position === 10);
    }
    await asFan(thirdFan);
    assert.equal((await interact(quizTask, "submit", { answers: [1], attempt_id: uuid(83) })).completed, true);
    await asFan(userId);
    assert.deepEqual(await counts(), { joined: 3, qualified: 3 });
    assert.deepEqual(await readFirst("SELECT progress,completed FROM mission_progress WHERE mission_id = $1 AND user_id = $2",
      [referralTask, userId]), { progress: 3, completed: true });
    assert.deepEqual(await readFirst("SELECT count(*)::int AS grants, sum(amount)::int AS points FROM point_transactions WHERE source_id = $1",
      [referralTask]), { grants: 1, points: 40 });

    await db.exec(await migration("20261227180000_mystery_qr_drops.sql"));
    await db.exec(await migration("20261227200000_complete_mystery_qr_setup.sql"));
    const adminQrMigration = await migration("20261227090001_require_campaign_location_for_admin_qr.sql");
    await db.exec(adminQrMigration);
    await db.exec(adminQrMigration);
    const place = uuid(91);
    const venue = uuid(92);
    await db.exec(`
      ALTER TABLE qr_codes ALTER COLUMN id SET DEFAULT gen_random_uuid();
      ALTER TABLE locations ADD COLUMN name text, ADD COLUMN venue_id uuid;
      ALTER TABLE interaction_sources ALTER COLUMN id SET DEFAULT gen_random_uuid();
      ALTER TABLE interaction_sources ADD COLUMN description text, ADD COLUMN reward_entries integer, ADD COLUMN metadata jsonb;
      INSERT INTO locations(id,campaign_id,category,is_active,name,venue_id)
        VALUES ('${place}','${campaignId}','vendor',true,'Public campaign pin','${venue}');
      INSERT INTO qr_codes(id,campaign_id,short_code,purpose) VALUES ('${uuid(93)}','${campaignId}','LEGACY','general');
      INSERT INTO scans (campaign_id,user_id,qr_id,status)
        VALUES ('${campaignId}','${userId}','${uuid(93)}','accepted');
      CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS 'SELECT true';
    `);
    const makeQr = async (purpose) => {
      const { code } = await readFirst(
        "SELECT public.create_promotion_qr($1,$2,p_location_id=>$3) AS code", [campaignId, purpose, place],
      );
      return readFirst("SELECT id,venue_id,interaction_source_id,public_code FROM qr_codes WHERE public_code=$1", [code]);
    };
    const generalQr = await makeQr("general");
    const vendorQr = await makeQr("vendor");
    assert.equal(generalQr.venue_id, venue);
    assert.ok(generalQr.interaction_source_id);
    const createDrop = (qr) => readFirst(`
      SELECT public.create_mystery_qr_drop(
        $1,$2,'Look for the blue lantern','Film tote','Collect at the booth',1,
        now() + interval '1 minute',now() + interval '1 hour') AS id
    `, [campaignId, qr]);
    await assert.rejects(createDrop(vendorQr.id), /active General QR/);
    await assert.rejects(createDrop(uuid(93)), /unused QR/);
    const { id: secretDrop } = await createDrop(generalQr.id);
    await assert.rejects(createDrop(generalQr.id), { code: "23505" });
    assert.deepEqual(await readFirst("SELECT venue_id,interaction_source_id FROM qr_codes WHERE id=$1",[generalQr.id]),
      { venue_id: null, interaction_source_id: null });
    assert.deepEqual(await readFirst("SELECT location_id FROM interaction_sources WHERE id=$1",[generalQr.interaction_source_id]),
      { location_id: place });
    assert.deepEqual(await readFirst("SELECT venue_id FROM qr_codes WHERE id=$1",[vendorQr.id]), { venue_id: venue });
    await db.exec("CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS 'SELECT false'");
    const secretCode = generalQr.public_code;
    await asFan(firstFan);
    await assert.rejects(scan(secretCode), { code: "HB001" });
    await db.query("UPDATE mystery_qr_drops SET starts_at=now()-interval '1 minute', active=false WHERE id=$1",[secretDrop]);
    await assert.rejects(scan(secretCode), { code: "HB001" });
    assert.deepEqual(await readFirst("SELECT use_count FROM qr_codes WHERE id=$1",[generalQr.id]), { use_count: 0 });
    assert.deepEqual(await readFirst("SELECT count(*)::int AS scans FROM scans WHERE qr_id=$1",[generalQr.id]), { scans: 0 });
    await db.query("UPDATE mystery_qr_drops SET active=true WHERE id=$1",[secretDrop]);
    const clues = () => db.query("SELECT public.get_mystery_qr_clues($1) AS clue", [campaignId]);
    const mysteryResult = async (id) => (await readFirst("SELECT public.get_mystery_qr_result($1) AS result",[id])).result;
    const prizes = async () => (await db.query("SELECT * FROM public.get_my_mystery_prizes($1)",[campaignId])).rows;
    assert.deepEqual((await clues()).rows, [{ clue: "Look for the blue lantern" }]);
    await asFan(firstFan);
    const winningScan = await scan(secretCode);
    assert.deepEqual(await mysteryResult(winningScan.scanId), { won: true, prize: "Film tote" });
    assert.equal((await scan(secretCode)).scanId, winningScan.scanId);
    const [ticket] = await prizes();
    assert.equal(ticket.instructions, "Collect at the booth");
    assert.equal((await prizes()).length, 1);
    await assert.rejects(db.query("SELECT public.fulfill_mystery_qr_prize($1)",[ticket.id]), { code: "42501" });
    await asFan(secondFan);
    const soldOutScan = await scan(secretCode);
    assert.deepEqual(await mysteryResult(soldOutScan.scanId), { won: false, prize: null });
    assert.equal(await mysteryResult(winningScan.scanId), null, "Fans cannot read another fan's result");
    assert.deepEqual(await prizes(), []);
    await db.query("UPDATE mystery_qr_drops SET ends_at=now() WHERE id=$1",[secretDrop]);
    await asFan(thirdFan);
    await assert.rejects(scan(secretCode), { code: "HB001" });
    assert.deepEqual((await clues()).rows, []);
    assert.equal((await readFirst("SELECT remaining FROM mystery_qr_drops WHERE id=$1",[secretDrop])).remaining, 0);
    assert.equal((await readFirst("SELECT count(*)::int AS total FROM mystery_qr_results WHERE drop_id=$1 AND won",[secretDrop])).total, 1);
    await db.exec("CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS 'SELECT true'");
    const collect = () => readFirst("SELECT public.fulfill_mystery_qr_prize($1) AS collected",[ticket.id]);
    assert.equal((await collect()).collected, true);
    assert.equal((await collect()).collected, false);
    await asFan(firstFan);
    assert.ok((await prizes())[0].fulfilled_at);

  } finally {
    await db.close();
  }
});

test("a mall scan leaves other booth scan sources available on the same map pin", () => {
  const [mall] = buildMapFeatures([{ id: "mall", category: "mall" }], [
    { id: "entrance", location_id: "mall", points: 5 },
    { id: "vr-booth", location_id: "mall", points: 10 },
  ], [{ interaction_source_id: "entrance" }]);
  assert.equal(mall.category, "activation");
  assert.deepEqual(mall.scannedSourceIds, ["entrance"]);
  assert.equal(mall.sources.length, 2);
});
