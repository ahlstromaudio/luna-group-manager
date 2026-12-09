// Shared test setup: the SDK as the `Luna` global (the Add On's scripts are classic scripts
// that read it), the logic files loaded for their globals, and a connected mock session.
import { Luna } from '@uaudio/luna-builder-sdk';

globalThis.Luna = Luna;
await import('../facts.js');
await import('../groups.js');
await import('../moves.js');
await import('../smart.js');
await import('../presets.js');
await import('../strips.js');
await import('./fixtures/mix.js');

export { Luna };
export const F = globalThis.GMFacts;
export const G = globalThis.GMGroups;
export const M = globalThis.GMMoves;
export const S = globalThis.GMSmart;
export const P = globalThis.GMPresets;
export const T = globalThis.GMStrips;

/** The mix fixture, connected. `autoSort`: 'schema1' (default), 'categories', 'schema2' or null. */
export async function mixSession(options = {}) {
  const engine = new Luna.MockEngine();
  globalThis.LunaMockSetup(engine, options);
  await engine.settled();
  const luna = await Luna.connect({ port_: engine.port() });
  const session = await luna.session();
  await session.ready();
  await session.buses.load();
  await session.groups.load();
  return { engine, luna, session };
}

export const byName = (session, name) => [...session.tracks.items, ...session.buses.items].find((c) => c.name.value === name);
export const groupNamed = (session, name) => session.groups.items.find((g) => g.name.value === name);
