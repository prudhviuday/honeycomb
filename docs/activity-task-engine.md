# Numbered activities and configurable task progress

## Two numeric identifiers

- `activity_number` identifies one activity occurrence (the compact sequence shown in logs, exports and support tools).
- `event_type_id` identifies the activity category in `public.activity_event_types`.

For example, the first, second and third qualifying referrals to one campaign are three rows with different `activity_number` values, the same referral event category, the same campaign, and different `entity_id` values for the referred friends. A completed task is another row with event type 17 (`task_completed`) and the mission ID as its entity.

The integer identity sequence is unique and ordered in normal use, but **not gapless**: database rollbacks and retries may leave gaps. Do not use activity numbers as counts or as a business rule.

## Task configuration

Existing tasks continue using their current processing. For an activity-driven task, set:

- `missions.progress_event_type_id`: the event category that advances progress.
- `missions.progress_mode = 'event_count'`: count recorded occurrences.
- `missions.progress_mode = 'distinct_entities'`: count distinct `entity_id` values, appropriate for “refer 3 different friends.”
- `target_value`: required count.
- `reward_points`: points awarded once when the target is reached.

Example: a task that awards 100 points when three different referred friends join a campaign:

```sql
insert into public.missions (
  campaign_id, name, description, mission_type, target_value,
  reward_points, is_active, progress_event_type_id, progress_mode
) values (
  '<CAMPAIGN_UUID>'::uuid,
  'Refer 3 friends to this movie',
  'Invite three different friends who join this campaign.',
  'referral_count',
  3,
  100,
  true,
  38,
  'distinct_entities'
);
```

## Informational API verifier registry

The API dispatcher in `supabase/functions/verify-activity/index.ts` does not contain a growing chain of action-specific branches. It asks the central registry in `supabase/functions/_shared/verification/index.ts` for a verifier.

To add a genuinely new verification method:

1. Create `supabase/functions/_shared/verification/verifiers/<method>.ts`.
2. Implement the shared `ActivityVerifier` contract from `verification/types.ts`.
3. Validate evidence using trusted server/database records. Never trust client-provided completion flags.
4. Register the action in the registry map in `verification/index.ts`.
5. If it awards progress or rewards, write the trusted activity through the atomic database engine after validation, with a stable idempotency key.
6. Add tests for success, invalid evidence, replay/duplicates and authorization. Add a migration only if the data model or transaction logic requires it.

This registry serves informational API actions such as QR preview. Reward-bearing task verification is a separate registry in `supabase/functions/_shared/verification/task-registry.ts`. A task using an existing task verifier should be configurable in HoneyBadgerAdmin; adding new evidence handling still requires a verifier module and a registry entry. Registration alone does not enable a task until the related migration and function version are deployed.

## Trusted write contract

`public.record_trusted_activity_and_progress(...)` is an internal database function. Execution is revoked from `PUBLIC`, `anon`, and `authenticated`. Call it only from trusted server/database functions after validating the underlying action.

The function is designed to:
1. Insert one numbered activity using an idempotency key.
2. Find active missions configured for that event type.
3. Compute progress from trusted app/server-origin activity rows.
4. Lock the user's campaign membership and mission-progress row.
5. Update the points ledger and balance in the same transaction; a database trigger writes the completion activity on the first transition to completed.

Do not grant direct client access to this helper. The activity log is the history, `mission_progress` is the current state, `referrals` stores the referral relationship, and `point_transactions` is the points ledger.

## Current integration boundary

The migration currently wires referral QR landing, signup-completed, and campaign-joined events into the helper. Existing scan and hunt processing is preserved; its established `process_scan` mission flow continues to handle current scan-count/hunt tasks. To move another action type to the generic engine, call the helper from that action's trusted validator and configure the corresponding mission event type. Do not treat browser-submitted activity as trusted evidence.

## Currently registered informational verifier

- `resolve_qr`: informational QR preview only. It does not record an activity or award points. Accepted QR scans that support configurable tasks still use the protected `process_scan` transaction, followed by the task-verifier dispatcher.


## Configurable verification and UI contract

Each task can choose a registered `verification_action` (or `event_progress` for existing trusted-event progress), admin-authored `verification_config` JSON, a centralized `ui_component` key, and presentation-only `ui_config` JSON. Never put credentials or quiz answers in UI settings.

HoneyBadgerAdmin fetches labels/descriptions from `complete-task`'s registry catalog. To add a capability, write one `TaskVerifier` module under `supabase/functions/_shared/verification/verifiers/`, register it in `task-registry.ts`, declare its required activity category/UI components, and add tests. The task form and API dispatcher need no new conditional branch for each verifier.

The `recorded_qr_scan` verifier checks the exact accepted scan returned by `process_scan`. Only scans marked by the trusted RPC can earn configured task credit. Older or directly written rows have no such marker. The verifier requires the scan to belong to the signed-in fan and the task campaign, fall inside the verification window, and satisfy the configured QR, venue, purpose or hunt rules. An accepted scan can advance several matching tasks, with one idempotency key per task, fan and scan. On completion, the RPC awards configured points and reward entries once. Claiming a reward remains a separate flow.

If verification is interrupted, scanning the same active code again can return the original accepted scan ID without granting scan points again. Retry still follows the per-task lookback window, which defaults to 120 seconds. This path has no automatic background retry. Install QR task routing (`20261227090002_route_configured_qr_tasks_through_verifier.sql`) and the accepted scan ID migration and deploy the matching `complete-task` function before enabling configured QR tasks.

### Vendor hunts and VR booths

Apply `20261227150000_vendor_hunts_and_vr_booth_qrs.sql` after the accepted scan ID migration. Deploy the matching scanner, map, task verifier and HoneyBadgerAdmin together in staging.

- **Three-vendor hunt.** In QR Manager, set each participating QR's purpose to Vendor and attach its business. Reuse the same business record for different outlets and codes. Pin participating outlets in the campaign map via their interaction sources. Use the three-vendor preset in Activity & Tasks, then set campaign, dates and rewards. The preset uses `{"kind":"vendor_hunt"}`, distinct-entity progress, a target of 3 and a map action. A business counts once per task and fan. The scan snapshots the business at acceptance.
- **VR booth reward.** Add an active Mall map location with booth directions. Link a dedicated interaction source at that location to each booth QR and set the QR purpose to Mall. Copy each dedicated QR's record ID from QR Manager. Use the VR preset with target 1 and enter those IDs in `qr_ids`, for example `{"kind":"vr_booth","qr_ids":["<booth-qr-uuid>"]}`. The server checks the exact accepted QR, same campaign and active mall pin. An ordinary entrance QR gives no VR task credit. Completing the task grants its configured points or reward entries. Staff present the dedicated code after the experience.

For a staging smoke test, scan two codes for one business, then two codes for different businesses. Progress should read 1, 1, 2, 3. At the mall, scan the entrance QR followed by the listed booth QR. Only the booth completes the VR task. Repeat both final codes to verify that rewards are issued once.

### Trailers, movie quizzes and qualified referrals

Apply the verified campaign activities and trailer/quiz migrations after vendor hunts. In Activity & Tasks, use the matching preset with a movie campaign and its reward settings.

- **Watch trailer.** Configure the movie's trailer as a direct HTTPS MP4, WebM or Ogg file. Set `watch_seconds` between 10 and 600 seconds, within the clip's length. Hunts opens the player and submits sequential playback checkpoints. The server bounds credit by elapsed time and rejects forward jumps. This checks reported playback, not a person's attention. External YouTube and Vimeo trailers remain watchable from the movie page without watch credit.
- **Movie quiz.** Enter a prompt, two to eight options and a zero-based `correct_option` for each question. Set `min_correct` to 0 for participation, or require a pass score. Set one to five attempts. Admin saves the task and its private key in one transaction. The fan receives only prompts and choices. Retries of the same submission reuse its original result.
- **Qualified referrals.** Join through a valid friend's QR or link on first entry to a campaign. The signup or join itself gives no referral task credit. A verified QR task, trailer task or quiz completion in that campaign qualifies the friend once. Further tasks by that friend leave the count unchanged. The movie invitation panel displays joined and qualified counts separately. Earlier join-only referrals are excluded from the new reward rule.

### Mystery QR drops

Apply the mystery-drop migration and `20261227200000_complete_mystery_qr_setup.sql`, then deploy the matching fan and admin apps. In QR Manager create a dedicated, unused active General QR. If QR Manager requires a location, pick an existing campaign pin as a placeholder. Keep the hidden location out of the map. In Activity & Tasks, open Mystery QR drops and enter the QR record ID, clue, prize stock, collection instructions and release window. Saving the drop disconnects that QR from the placeholder pin and venue. Print the code only after the drop is saved.

The movie page publishes only clues. The accepted scan transaction locks the drop and reserves one prize per fan while stock lasts. The scan overlay announces a win or sold-out result. Rewards keeps the collection ticket even if the fan closes the reveal. Staff check the ticket against Admin and mark it collected once. A photographed QR can still be shared, so use this printed-code flow for suitable prizes.

In staging, try two fans for the last prize, a replay of the winning scan, a scan before opening and then again after opening, a paused or expired drop, an unrelated QR, cross-account prize access and a repeated fulfillment attempt. Also check the reveal with reduced motion enabled.
