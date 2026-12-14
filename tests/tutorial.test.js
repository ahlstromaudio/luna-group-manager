import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
const ctx = {};
ctx.globalThis = ctx;
vm.runInNewContext(readFileSync(new URL('../tutorial.js', import.meta.url), 'utf8'), ctx);
const { STEPS } = ctx.GMTour;

// Parts the page draws itself (the grid), and how main.js makes them.
const DRAWN = { '#grid tbody': "createElement('tbody')", '#grid th.col': "className = 'col", '#grid th.corner': "'corner'" };

describe('the first-run tour', () => {
  it('starts with a welcome card and ends where it can be replayed', () => {
    expect(STEPS[0].target).toBeUndefined();
    expect(STEPS.at(-1).text).toMatch(/Take the tour/);
    expect(STEPS.length).toBeGreaterThan(5);
  });

  it('points every step at something in the window', () => {
    for (const step of STEPS.filter((s) => s.target)) {
      const id = /^#([\w-]+)$/.exec(step.target)?.[1];
      if (id) expect(html, step.target).toContain(`id="${id}"`);
      else {
        expect(DRAWN[step.target], step.target).toBeDefined();
        expect(html).toContain('id="grid"');
        expect(main, step.target).toContain(DRAWN[step.target]);
      }
    }
  });

  it('has replay in Settings and the ••• menu, and loads before main.js', () => {
    expect(html).toContain('id="replayTour"');
    expect(main).toContain("item('Take the tour'");
    expect(html.indexOf('src="tutorial.js"')).toBeGreaterThan(-1);
    expect(html.indexOf('src="tutorial.js"')).toBeLessThan(html.indexOf('src="main.js"'));
  });
});
