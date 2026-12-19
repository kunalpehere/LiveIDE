import { expect, it } from "vitest";
import { runCollaborationPerformance } from "../scripts/collaboration-performance.mjs";

it.each([2, 5, 10])("converges %i real authorized clients without losing concurrent or offline edits", async clients => {
  const report = await runCollaborationPerformance([clients]);
  const result = report.scenarios[0];
  expect(result).toMatchObject({ clients, converged: true, lostUpdates: 0, concurrentEdits: clients * 5, offlineEdits: clients });
  expect(result.networkRoundTrip.count).toBe(clients * 5);
  expect(result.clientApplication.every(timing => timing.count > 0)).toBe(true);
}, 90_000);

it("reduces frames and authorization requests for the same bounded burst under slow authority", async () => {
  const options = { updatesPerRound: 5, authorityDelayMs: 100 };
  const [baseline] = (await runCollaborationPerformance([2], { ...options, coalesceUpdates: false })).scenarios;
  const [batched] = (await runCollaborationPerformance([2], options)).scenarios;

  for (const result of [baseline, batched]) {
    expect(result).toMatchObject({ converged: true, lostUpdates: 0, concurrentEdits: 50, offlineEdits: 2, unexpectedCloseCodes: [] });
  }
  expect(baseline.incrementalFrames).toBe(50);
  expect(batched.incrementalFrames).toBe(10);
  expect(batched.mutatingFrames).toBe(baseline.mutatingFrames - 40);
  expect(batched.authorizationRequests).toBeLessThan(baseline.authorizationRequests);
  expect(batched.peakBurstFramesPerSocket).toBe(1);
}, 60_000);
