import { describe, it, expect } from 'vitest';
import { Luna, G } from './helpers.js';

async function twoSessions() {
  const engine = new Luna.MockEngine();
  engine.addSession('old', { name: 'batch e songs', tracks: ['Kick', 'Snare'] });
  await engine.settled();
  const luna = await Luna.connect({ port_: engine.port() });
  await luna.sessions.ready();
  return { engine, luna };
}

describe('following the focused session', () => {
  it('moves to a session loaded over the focused one', async () => {
    const { engine, luna } = await twoSessions();
    const seen = [];
    const f = G.followSession(luna, (s) => seen.push(s?.uid));
    expect(f.current().uid).toBe('old');
    engine.loadOver('new', { name: 'pink wine', tracks: ['Vox'] });
    await engine.settled();
    await luna.settled();
    await f.recheck();
    expect(f.current().uid).toBe('new');
    expect(seen.at(-1)).toBe('new');
    f.off();
  });

  it('finds a focus change LUNA did not push, on recheck', async () => {
    const { engine, luna } = await twoSessions();
    engine.addSession('second', { name: 'pink wine', focused: false, tracks: ['Vox'] });
    await engine.settled();
    await luna.settled();
    const seen = [];
    const f = G.followSession(luna, (s) => seen.push(s?.uid));
    // LUNA switches focus without telling this page.
    engine.nodes.get('/sessions').properties.set('focused_session', 'second');
    await f.recheck();
    expect(f.current().uid).toBe('second');
    expect(seen).toEqual(['second']);
    f.off();
  });
});
