/* SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2026 rD227 (XvSu)
 * This program is free software: you can redistribute it and/or modify it
 * under the GNU General Public License, version 3 or any later version.
 * This program is distributed WITHOUT ANY WARRANTY; see the component LICENSE.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../source/js/pixel-garden-core');
const { parseCalendar, generate } = require('../scripts/pixel-garden');

function calendar() {
  return Array.from({ length: 7 }, (_, index) => `<td id="day-${index}" data-level="2" data-date="2026-09-${21 + index}"></td><tool-tip for="day-${index}">${index === 0 ? 'No' : index === 6 ? '1,234' : index} contributions on September.</tool-tip>`).join('');
}

async function cacheFixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pixel-garden-review-'));
  const originalFetch = global.fetch;
  t.after(async () => { global.fetch = originalFetch; await fs.rm(base, { recursive: true, force: true }); });
  const directory = path.join(base, '.cache/pixel-garden');
  await fs.mkdir(directory, { recursive: true });
  const hexo = { base_dir: base, config: { pixel_garden: { username: 'xusu616', gitlab_username: 'xusu616' } }, log: { warn() {} } };
  return { base, directory, hexo,
    build: async () => JSON.parse((await generate(hexo)).find(route => route.path === 'garden/data.json').data) };
}

test('Shanghai date crosses midnight independently of the visitor timezone', () => {
  assert.equal(core.dateKey(new Date('2026-10-03T15:59:59Z'), 'Asia/Shanghai'), '2026-10-03');
  assert.equal(core.dateKey(new Date('2026-10-03T16:00:00Z'), 'Asia/Shanghai'), '2026-10-04');
  assert.equal(core.dateKey(new Date('2026-10-03T16:00:00Z'), 'America/Los_Angeles'), '2026-10-03');
});

test('Monday and Sunday boundaries also work across New Year', () => {
  const sunday = core.makeWeek([], '2026-10-04');
  assert.equal(sunday.start, '2026-09-28');
  assert.equal(sunday.end, '2026-10-04');
  assert.equal(sunday.days.filter(day => day.future).length, 0);
  const monday = core.makeWeek([], '2026-10-05');
  assert.equal(monday.start, '2026-10-05');
  assert.equal(monday.days.filter(day => day.future).length, 6);
  const newYear = core.makeWeek([], '2027-01-01');
  assert.equal(newYear.start, '2026-12-28');
  assert.equal(newYear.end, '2027-01-03');
});

test('all four seasons and southern hemisphere inversion', () => {
  for (const [month, north, south] of [['01', 'winter', 'summer'], ['03', 'spring', 'autumn'], ['06', 'summer', 'winter'], ['09', 'autumn', 'spring'], ['12', 'winter', 'summer']]) {
    assert.equal(core.seasonFor(`2026-${month}-01`, 'north'), north);
    assert.equal(core.seasonFor(`2026-${month}-01`, 'south'), south);
  }
});

test('missing, future, zero and growing days remain distinct', () => {
  const week = core.makeWeek([
    { date: '2026-09-28', count: 0 }, { date: '2026-09-29', count: 2 },
    { date: '2026-09-30', count: -1 }, { date: '2026-10-04', count: 99 }
  ], '2026-10-03');
  assert.equal(week.days[0].stage, 0);
  assert.equal(week.days[1].stage, 1);
  assert.equal(week.days[2].count, null);
  assert.equal(week.days[6].future, true);
  assert.equal(week.days[6].count, null);
  assert.equal(week.complete, false);
  assert.equal(week.delta, null);
  assert.deepEqual([0, 1, 2, 3, 5, 6, 9, 10, 100].map(core.stageFor), [0, 1, 1, 2, 2, 3, 3, 4, 4]);
});

test('trend compares equal elapsed days, excluding the previous Sunday', () => {
  const counts = Array.from({ length: 14 }, (_, index) => ({ date: core.shiftDate('2026-09-21', index), count: index === 6 ? 100 : index < 7 ? 2 : 3 }));
  const week = core.makeWeek(counts, '2026-10-03');
  assert.equal(week.total, 18);
  assert.equal(week.previous, 12);
  assert.equal(week.delta, 6);
  assert.equal(week.complete, true);
});

test('GitHub tooltips are joined by cell ID, with zero and comma counts parsed', () => {
  const parsed = parseCalendar(calendar());
  assert.equal(parsed.length, 7);
  assert.deepEqual(parsed[0], { date: '2026-09-21', count: 0 });
  assert.deepEqual(parsed[6], { date: '2026-09-27', count: 1234 });
  assert.throws(() => parseCalendar('<html>Loading…</html>'), /format is unavailable/);
});

test('SVG escapes user labels and does not report missing contributions as zero', () => {
  const week = core.makeWeek([], '2026-10-03');
  const badge = core.renderBadge(week, '<script>');
  assert.ok(badge.includes('&lt;script&gt;'));
  assert.ok(!badge.includes('<script>'));
  assert.ok(badge.includes('Contributions unavailable'));
  assert.ok(!badge.includes('0 contributions this week'));
  assert.equal((core.renderScene(week).match(/<g>/g) || []).length, 7);
});

test('history browsing keeps real today separate and does not turn future weeks into zero', () => {
  const counts = Array.from({ length: 7 }, (_, i) => ({ date: core.shiftDate('2026-09-21', i), count: 2 }));
  const past = core.makeWeek(counts, '2026-10-03', 'north', '2026-09-23');
  assert.equal(past.start, '2026-09-21');
  assert.equal(past.total, 14);
  assert.equal(past.complete, true);
  assert.equal(past.days.some(day => day.today), false);
  const future = core.makeWeek(counts, '2026-10-03', 'north', '2026-10-12');
  assert.equal(future.complete, false);
  assert.equal(future.delta, null);
  assert.ok(future.days.every(day => day.future && day.count === null));
});

test('monthly calendar handles leap years, alignment and December rollover', () => {
  const leap = core.makeMonth([], '2026-10-03', 'north', '2024-02-15');
  assert.equal(leap.start, '2024-02-01');
  assert.equal(leap.end, '2024-02-29');
  assert.equal(leap.days.length, 29);
  assert.equal(leap.cells.length, 42);
  assert.equal(leap.cells[0], null);
  assert.equal(leap.cells[3].date, '2024-02-01');
  assert.equal(core.makeMonth([], '2026-10-03', 'north', '2025-02-15').days.length, 28);
  assert.equal(core.shiftMonth('2026-12-31', 1), '2027-01-01');
  assert.equal(core.shiftMonth('2027-01-31', -1), '2026-12-01');
});

test('monthly totals compare matching elapsed days and distinguish unknown from future', () => {
  const counts = [
    { date: '2026-09-01', count: 1 }, { date: '2026-09-02', count: 1 }, { date: '2026-09-03', count: 1 },
    { date: '2026-10-01', count: 5 }, { date: '2026-10-02', count: 2 }, { date: '2026-10-03', count: 10 }
  ];
  const month = core.makeMonth(counts, '2026-10-03');
  assert.equal(month.total, 17);
  assert.equal(month.previous, 3);
  assert.equal(month.delta, 14);
  assert.equal(month.days[3].future, true);
  assert.equal(month.days[3].count, null);
  const missing = core.makeMonth(counts.slice(0, -1), '2026-10-03');
  assert.equal(missing.complete, false);
  assert.equal(missing.days[2].future, false);
  assert.equal(missing.days[2].count, null);
  assert.equal(missing.delta, null);
});

test('a longer month compares only dates which exist in the preceding month', () => {
  const counts = [
    ...Array.from({ length: 28 }, (_, i) => ({ date: core.shiftDate('2026-02-01', i), count: 1 })),
    ...Array.from({ length: 31 }, (_, i) => ({ date: core.shiftDate('2026-03-01', i), count: i === 30 ? 100 : 2 }))
  ];
  const month = core.makeMonth(counts, '2026-10-03', 'north', '2026-03-15');
  assert.equal(month.total, 160);
  assert.equal(month.previous, 28);
  assert.equal(month.delta, 28);
});

test('wind applies only to living plants and monthly SVG retains all calendar cells', () => {
  const counts = [{ date: '2026-09-28', count: 0 }, { date: '2026-09-29', count: 1 }];
  const scene = core.renderScene(core.makeWeek(counts, '2026-10-03'));
  assert.equal((scene.match(/class="pg-plant"/g) || []).length, 1);
  assert.ok(scene.includes('transform-origin:48px 89px'));
  const month = core.makeMonth(counts, '2026-10-03', 'north', '2026-09-01');
  const svg = core.renderMonth(month, { url: '/spring.png', width: 1254, height: 1254 });
  assert.equal((svg.match(/<title>/g) || []).length, 30);
  assert.equal((svg.match(/class="pg-shrub"/g) || []).length, 1);
  assert.ok(svg.includes('viewBox="0 0 224 192"'));
});

test('weather follows the viewed season in both views, including hemisphere inversion', () => {
  for (const [date, kind] of [['2026-04-01', 'rain'], ['2026-07-01', null], ['2026-10-01', 'leaves'], ['2026-01-01', 'snow']]) {
    const week = core.makeWeek([], '2026-10-03', 'north', date);
    const month = core.makeMonth([], '2026-10-03', 'north', date);
    for (const [svg, distance] of [[core.renderScene(week), 124], [core.renderMonth(month), 204]]) {
      if (!kind) {
        assert.ok(!svg.includes('class="pg-weather"'));
        continue;
      }
      assert.ok(svg.includes(`data-weather="${kind}" aria-hidden="true" pointer-events="none"`));
      assert.ok(svg.includes(`--pg-fall-distance:${distance}px`));
      const particles = svg.match(/class="pg-weather-particle /g) || [];
      assert.ok(particles.length > 0 && particles.length <= 12);
    }
  }
  const south = core.makeMonth([], '2026-10-03', 'south');
  assert.ok(core.renderMonth(south).includes('data-weather="rain"'));
});

test('cherry canopies reflect growth without turning missing or future days into shrubs', async () => {
  const sheets = JSON.parse(await fs.readFile(path.join(__dirname, '..', 'source', 'garden', 'sprites', 'manifest.json'), 'utf8'));
  const counts = [0, 1, 3, 6, 10].map((count, i) => ({ date: core.shiftDate('2026-04-01', i), count }));
  const spring = core.renderMonth(core.makeMonth(counts, '2026-04-07'), { ...sheets.spring, url: sheets.spring.file });
  assert.equal((spring.match(/class="pg-shrub"/g) || []).length, 4);
  assert.equal((spring.match(/class="pg-sakura-canopy"/g) || []).length, 4);
  assert.ok(!spring.includes('class="pg-shrub-canopy"'));
  assert.ok(spring.includes('2026-04-06 Mon: Contributions unavailable'));
  assert.ok(spring.includes('2026-04-08 Wed: Not yet'));
  assert.ok(spring.includes('2026-04-05 Sun: 10 contributions · Bloom'));
  const summer = core.renderMonth(core.makeMonth(counts.map(day => ({ ...day, date: day.date.replace('-04-', '-07-') })), '2026-07-07'), { ...sheets.summer, url: sheets.summer.file });
  assert.equal((summer.match(/class="pg-shrub-canopy"/g) || []).length, 4);
  assert.ok(!summer.includes('pg-sakura-canopy'));
});

test('monthly decorations use only the four busiest days at 15 or more contributions', async () => {
  const sheets = JSON.parse(await fs.readFile(path.join(__dirname, '..', 'source', 'garden', 'sprites', 'manifest.json'), 'utf8'));
  const counts = [15, 16, 16, 20, 14, 25].map((count, index) => ({ date: core.shiftDate('2026-04-01', index), count }));
  const month = core.makeMonth(counts, '2026-04-07');
  assert.deepEqual(core.specialDatesFor(month), ['2026-04-06', '2026-04-04', '2026-04-02', '2026-04-03']);
  const svg = core.renderMonth(month, { ...sheets.spring, url: sheets.spring.file }, { decorationSprites: { sparrow: '/sparrow.png' } });
  assert.equal((svg.match(/class="pg-month-decoration pg-month-visitor"/g) || []).length, 4);
  assert.equal((svg.match(/href="\/sparrow.png"/g) || []).length, 4);
  assert.equal(core.specialDatesFor(core.makeMonth([{ date: '2026-04-01', count: 15 }], '2026-04-02')).length, 1);
});

test('summer alternates lemonade with an animal, while winter replaces its special shrub with lit artwork', async () => {
  const sheets = JSON.parse(await fs.readFile(path.join(__dirname, '..', 'source', 'garden', 'sprites', 'manifest.json'), 'utf8'));
  const summer = core.makeMonth([{ date: '2026-07-01', count: 15 }, { date: '2026-07-02', count: 15 }], '2026-07-03');
  assert.notEqual(core.decorationFor(summer.days[0], 'summer'), core.decorationFor(summer.days[1], 'summer'));
  const summerSvg = core.renderMonth(summer, { ...sheets.summer, url: sheets.summer.file }, { decorationSprites: { frog: '/frog.png', lemonade: '/lemonade.png' } });
  assert.ok(summerSvg.includes('href="/frog.png"'));
  assert.ok(summerSvg.includes('href="/lemonade.png"'));
  assert.ok(!summerSvg.includes('pg-winter-lights'));
  const winter = core.makeMonth([{ date: '2026-01-01', count: 15 }, { date: '2026-01-02', count: 14 }], '2026-01-03');
  const winterSvg = core.renderMonth(winter, { ...sheets.winter, url: sheets.winter.file }, { decorationSprites: { sparrow: '/sparrow.png', winterLit: '/winter-lit.png' } });
  assert.equal((winterSvg.match(/href="\/winter-lit.png"/g) || []).length, 1);
  assert.equal((winterSvg.match(/href="winter-growth-v1.png"/g) || []).length, 1);
  assert.ok(!winterSvg.includes('pg-winter-lights'));
  assert.ok(!winterSvg.includes('href="/sparrow.png"'));
});

test('sprite atlas stages select separate cells without drawing zero, unknown or future plants', () => {
  const counts = [0, 1, 3, 6, 10].map((count, i) => ({ date: core.shiftDate('2026-04-01', i), count }));
  const month = core.makeMonth(counts, '2026-04-07');
  const svg = core.renderMonth(month, { url: '/blog/garden/sprites/spring.png?a=1&b=2', width: 1254, height: 1254 });
  assert.equal((svg.match(/<image /g) || []).length, 4);
  for (const slot of ['0 0', '627 0', '0 627', '627 627']) assert.ok(svg.includes(`viewBox="${slot} 627 627"`));
  assert.ok(svg.includes('href="/blog/garden/sprites/spring.png?a=1&amp;b=2"'));
  assert.ok(svg.includes('2026-04-06 Mon: Contributions unavailable'));
  assert.ok(svg.includes('2026-04-08 Wed: Not yet'));
});

test('weekly image plants stay rooted at the wind pivot and respect column width', () => {
  const counts = [0, 1, 3, 6, 10].map((count, i) => ({ date: core.shiftDate('2026-09-28', i), count }));
  const frames = Array.from({ length: 4 }, (_, i) => ({ x: i % 2 * 100, y: Math.floor(i / 2) * 100, width: 70, height: 90 }));
  const scene = core.renderScene(core.makeWeek(counts, '2026-10-03'), { url: '/tree.png', width: 200, height: 200, frames });
  assert.equal((scene.match(/<image /g) || []).length, 4);
  assert.equal((scene.match(/class="pg-plant"/g) || []).length, 4);
  for (const match of scene.matchAll(/class="pg-sprite" x="[^"]+" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g)) {
    assert.ok(Math.abs(Number(match[1]) + Number(match[3]) - 89) < 1e-9);
    assert.ok(Number(match[2]) <= 27);
  }
  assert.ok(!core.renderBadge(core.makeWeek(counts, '2026-10-03'), 'rD227').includes('<image '));
});

test('side-view scale enlarges real seasonal sprites while keeping roots and edge crowns inside the scene', async () => {
  const sheets = JSON.parse(await fs.readFile(path.join(__dirname, '..', 'source', 'garden', 'sprites', 'weekly-manifest.json'), 'utf8'));
  const dates = { spring: '2026-04-06', summer: '2026-07-06', autumn: '2026-09-07', winter: '2026-01-05' };
  const boxes = svg => Array.from(svg.matchAll(/class="pg-sprite" x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g), match => match.slice(1).map(Number));
  for (const [season, date] of Object.entries(dates)) {
    const week = core.makeWeek(Array.from({ length: 7 }, (_, i) => ({ date: core.shiftDate(date, i), count: [10, 1, 3, 6, 10, 3, 10][i] })), '2026-10-03', 'north', date);
    const sheet = { ...sheets[season], url: sheets[season].file };
    const normal = boxes(core.renderScene(week, sheet));
    const larger = boxes(core.renderScene(week, sheet, { plantScale: 1.5 }));
    assert.equal(larger.length, 7);
    larger.forEach(([x, y, width, height], i) => {
      assert.ok(Math.abs(width - normal[i][2] * 1.5) < 1e-9);
      assert.ok(Math.abs(height - normal[i][3] * 1.5) < 1e-9);
      assert.ok(Math.abs(y + height - 89) < 1e-9);
      assert.ok(x >= 2 - 1e-9 && x + width <= 222 + 1e-9);
    });
  }
});

test('monthly scaling allows overlap above all ground tiles and retains complete edge crowns', async () => {
  const sheets = JSON.parse(await fs.readFile(path.join(__dirname, '..', 'source', 'garden', 'sprites', 'manifest.json'), 'utf8'));
  const boxes = svg => Array.from(svg.matchAll(/class="pg-sprite" x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g), match => match.slice(1).map(Number));
  const dates = { spring: '2026-04-01', summer: '2026-07-01', autumn: '2026-09-01', winter: '2026-01-01' };
  for (const [season, sheet] of Object.entries(sheets)) {
    const date = dates[season];
    const month = core.makeMonth(Array.from({ length: 30 }, (_, i) => ({ date: core.shiftDate(date, i), count: i < 5 ? [0, 1, 3, 6, 10][i] : 10 })), '2026-10-03', 'north', date);
    const artwork = { ...sheet, url: sheet.file };
    const normal = boxes(core.renderMonth(month, artwork));
    const svg = core.renderMonth(month, artwork, { plantScale: 1.5 });
    const larger = boxes(svg);
    assert.equal(larger.length, 29);
    larger.forEach(([x, y, width, height], i) => {
      assert.equal(width, normal[i][2] * 1.5);
      assert.equal(height, normal[i][3] * 1.5);
      assert.ok(x >= 1 && x + width <= 223 && y >= 1 && y + height <= 191);
    });
    assert.ok(larger.some(([, , width]) => width > 32));
    assert.ok(svg.lastIndexOf('</title>') < svg.indexOf('<g class="pg-month-plants"'));
  }
});

test('monthly artwork missing shows known counts separately from zero, unknown and future days', () => {
  const month = core.makeMonth([{ date: '2026-10-01', count: 0 }, { date: '2026-10-02', count: 7 }], '2026-10-03');
  const svg = core.renderMonth(month);
  assert.equal((svg.match(/class="pg-month-value"/g) || []).length, 1);
  assert.ok(/class="pg-month-value"[^>]+>7<\/text>/.test(svg));
  assert.ok(svg.includes('2026-10-01 Thu: 0 contributions'));
  assert.ok(svg.includes('2026-10-03 Sat: Contributions unavailable'));
  assert.ok(svg.includes('2026-10-04 Sun: Not yet'));
  assert.ok(!svg.includes('<image ') && !svg.includes('class="pg-shrub"'));
});

test('generator writes a real snapshot, reuses cache on failure, and handles no cache', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pixel-garden-test-'));
  const originalFetch = global.fetch;
  const warnings = [];
  const hexo = { base_dir: base, config: { root: '/blog/', pixel_garden: { username: 'rD227', live_refresh: false } }, log: { warn: message => warnings.push(message) } };
  const cacheDir = path.join(base, '.cache', 'pixel-garden');
  const cache = path.join(cacheDir, 'rD227.json');
  t.after(async () => {
    global.fetch = originalFetch;
    await fs.rm(base, { recursive: true, force: true });
  });
  global.fetch = async () => ({ ok: true, text: async () => calendar() });
  let routes = await generate(hexo);
  const route = name => routes.find(item => item.path === name);
  assert.equal(JSON.parse(route('garden/config.json').data).snapshotUrl, '/blog/garden/data.json?v=4');
  assert.equal(JSON.parse(route('garden/config.json').data).liveRefresh, false);
  assert.equal(JSON.parse(route('garden/config.json').data).spriteSheets, undefined);
  assert.equal(JSON.parse(route('garden/data.json').data).contributions.find(day => day.date === '2026-09-27').count, 1234);
  hexo.source_dir = path.join(__dirname, '..', 'source');
  routes = await generate(hexo);
  const sheets = JSON.parse(route('garden/config.json').data).spriteSheets;
  assert.deepEqual(Object.keys(sheets), ['spring', 'summer', 'autumn', 'winter']);
  assert.equal(sheets.spring.url, '/blog/garden/sprites/spring-growth-v1.png');
  assert.equal(sheets.spring.width, 1254);
  const weeklySheets = JSON.parse(route('garden/config.json').data).weeklySpriteSheets;
  assert.equal(weeklySheets.winter.url, '/blog/garden/sprites/winter-weekly-v1.png');
  assert.equal(weeklySheets.winter.frames.length, 4);
  hexo.source_dir = path.join(base, 'source');
  global.fetch = async () => { throw new Error('offline'); };
  routes = await generate(hexo);
  assert.equal(JSON.parse(route('garden/data.json').data).stale, true);
  await fs.unlink(cache);
  await fs.unlink(path.join(cacheDir, 'github-rD227.json'));
  routes = await generate(hexo);
  assert.equal(JSON.parse(route('garden/data.json').data).unavailable, true);
  assert.ok(route('garden/week.svg').data.includes('Contributions unavailable'));
  assert.equal(warnings.length, 2);
  hexo.config.pixel_garden.enable = false;
  assert.deepEqual(await generate(hexo), []);
});

test('generator counts unique GitLab commits on their author dates and discards legacy totals', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pixel-garden-gitlab-test-'));
  const originalFetch = global.fetch;
  t.after(async () => {
    global.fetch = originalFetch;
    await fs.rm(base, { recursive: true, force: true });
  });
  const timezone = 'Asia/Shanghai';
  const today = core.dateKey(new Date(), timezone);
  const pushDate = core.shiftDate(today, -1);
  const authorDate = core.shiftDate(today, -5);
  const authoredAt = `${core.shiftDate(authorDate, -1)}T18:00:00Z`;
  const legacy = { username: 'rD227', updatedAt: new Date().toISOString(), contributions: parseCalendar(calendar()) };
  const cacheDir = path.join(base, '.cache', 'pixel-garden');
  const cachePath = path.join(cacheDir, 'rD227.json');
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.writeFile(cachePath, JSON.stringify({ ...legacy, contributions: [...legacy.contributions, { date: pushDate, count: 341 }] }));

  let eventRevision = 0;
  const event = project_id => ({ project_id, created_at: new Date(Date.parse(`${pushDate}T09:19:00Z`) + eventRevision * 1000).toISOString(), push_data: { ref_type: 'branch', commit_to: 'tip', commit_count: 390 } });
  const commit = id => ({ id, authored_date: authoredAt, committed_date: `${pushDate}T09:19:00Z` });
  const projects = [];
  let gitlabResponse = 3;
  global.fetch = async url => {
    const { hostname, pathname, searchParams } = new URL(url);
    if (hostname === 'github.com') return { ok: true, text: async () => calendar() };
    if (hostname === 'xusu616.gitlab.io') return { ok: true, json: async () => ({ ...legacy, contributions: [...legacy.contributions, { date: pushDate, count: 671 }] }) };
    if (pathname.endsWith('/events')) {
      const events = searchParams.get('page') === '1' ? Array(100).fill(event(1)) : [event(2)];
      return { ok: true, json: async () => events };
    }
    if (pathname.endsWith('/repository/commits')) {
      assert.equal(searchParams.get('author'), 'xusu616');
      assert.equal(searchParams.get('all'), 'true');
      const project = pathname.split('/')[4];
      projects.push(project);
      if (gitlabResponse === null && project === '2') return { ok: false, status: 503 };
      const commits = gitlabResponse === 1 ? [commit('a')] :
        project === '1' ? [commit('a'), commit('b')] : [commit('a'), commit('c')];
      return { ok: true, json: async () => commits };
    }
    assert.fail(`Unexpected request: ${url}`);
  };
  const warnings = [];
  const hexo = { base_dir: base, config: { pixel_garden: { username: 'rD227', gitlab_username: 'xusu616', timezone } }, log: { warn: message => warnings.push(message) } };
  const routes = await generate(hexo);
  const snapshot = JSON.parse(routes.find(route => route.path === 'garden/data.json').data);
  const counts = new Map(snapshot.contributions.map(({ date, count }) => [date, count]));
  assert.deepEqual(projects.sort(), ['1', '2']);
  assert.equal(counts.get(authorDate), 3);
  assert.equal(counts.get(pushDate), 0);
  assert.deepEqual(warnings, []);
  assert.deepEqual(JSON.parse(await fs.readFile(cachePath, 'utf8')), snapshot);

  async function updatedSnapshot() {
    eventRevision++;
    const updatedRoutes = await generate(hexo);
    return JSON.parse(updatedRoutes.find(route => route.path === 'garden/data.json').data);
  }
  gitlabResponse = null;
  const cached = await updatedSnapshot();
  assert.equal(cached.stale, true);
  assert.equal(cached.contributions.find(day => day.date === authorDate).count, 3);
  gitlabResponse = 1;
  const recovered = await updatedSnapshot();
  assert.equal(recovered.stale, false);
  assert.equal(recovered.contributions.find(day => day.date === authorDate).count, 1);
});

test('GitLab rate limits retain successful repositories and resume without losing or multiplying commits', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pixel-garden-partial-test-'));
  const originalFetch = global.fetch;
  t.after(async () => { global.fetch = originalFetch; await fs.rm(base, { recursive: true, force: true }); });
  const today = core.dateKey(new Date(), 'Asia/Shanghai');
  const authoredAt = `${today}T01:00:00Z`;
  const day = core.dateKey(new Date(authoredAt), 'Asia/Shanghai');
  const requests = [];
  const warnings = [];
  let limited = true;
  let offline = false;
  const hexo = { base_dir: base, config: { pixel_garden: { username: 'xusu616', gitlab_username: 'xusu616' } }, log: { warn: message => warnings.push(message) } };
  global.fetch = async url => {
    const { hostname, pathname } = new URL(url);
    if (offline) throw new Error('offline');
    if (hostname === 'github.com') return { ok: true, text: async () => calendar() };
    if (hostname === 'xusu616.gitlab.io') return { ok: false, status: 404 };
    if (pathname.endsWith('/events')) return { ok: true, json: async () => [1, 2, 3].map(project_id => ({ project_id, created_at: authoredAt, push_data: { ref_type: 'branch', commit_count: 390 } })) };
    const project = pathname.split('/')[4];
    requests.push(project);
    if (limited && project === '2') return { ok: false, status: 429 };
    return { ok: true, json: async () => (project === '1' ? ['shared', 'a'] : project === '2' ? ['shared', 'b'] : ['c']).map(id => ({ id, authored_date: authoredAt })) };
  };
  const snapshot = async () => JSON.parse((await generate(hexo)).find(route => route.path === 'garden/data.json').data);
  const first = await snapshot();
  assert.equal(first.stale, true);
  assert.equal(first.contributions.find(item => item.date === day).count, 2);
  assert.deepEqual(requests, ['1', '2'], 'Do not keep requesting after HTTP 429');
  assert.equal(first.sources.gitlab.projects['1'].commits.length, 2);
  assert.equal(JSON.parse(await fs.readFile(path.join(base, '.cache/pixel-garden/gitlab-xusu616.json'))).projects['1'].commits.length, 2);
  assert.equal(first.contributions.find(item => item.date === core.shiftDate(today, -2)), undefined, 'Unknown days must not be filled with zero');

  offline = true;
  const cached = await snapshot();
  assert.equal(cached.contributions.find(item => item.date === day).count, 2);
  assert.equal(cached.sources.gitlab.updatedAt, first.sources.gitlab.updatedAt);
  assert.equal(cached.stale, true);
  offline = false;
  limited = false;
  requests.length = 0;
  const recovered = await snapshot();
  assert.deepEqual(requests, ['2', '3'], 'A completed unchanged repository must not be fetched again');
  assert.equal(recovered.contributions.find(item => item.date === day).count, 4, 'The same SHA in two repositories counts once');
  assert.equal(recovered.stale, false);
  assert.ok(warnings.length > 0);
});

test('a later GitLab page failure keeps the complete repository cache and other newly fetched commits', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pixel-garden-pages-test-'));
  const originalFetch = global.fetch;
  t.after(async () => { global.fetch = originalFetch; await fs.rm(base, { recursive: true, force: true }); });
  const today = core.dateKey(new Date(), 'Asia/Shanghai');
  const stamp = `${today}T01:00:00Z`;
  const old = { username: 'xusu616', timezone: 'Asia/Shanghai', updatedAt: stamp,
    contributions: [{ date: today, count: 3 }], projects: {
      2: { lastEvent: 'previous', updatedAt: stamp, commits: ['a', 'b', 'c'].map(id => ({ id, date: today })) }
    } };
  await fs.mkdir(path.join(base, '.cache/pixel-garden'), { recursive: true });
  await fs.writeFile(path.join(base, '.cache/pixel-garden/gitlab-xusu616.json'), JSON.stringify(old));
  const hexo = { base_dir: base, config: { pixel_garden: { username: 'xusu616', gitlab_username: 'xusu616' } }, log: { warn() {} } };
  global.fetch = async url => {
    const { hostname, pathname, searchParams } = new URL(url);
    if (hostname === 'github.com') return { ok: true, text: async () => calendar() };
    if (hostname === 'xusu616.gitlab.io') return { ok: false, status: 404 };
    if (pathname.endsWith('/events')) return { ok: true, json: async () => [1, 2].map(project_id => ({ project_id, created_at: stamp, push_data: { ref_type: 'branch' } })) };
    if (pathname.includes('/projects/1/')) return { ok: true, json: async () => [{ id: 'new', authored_date: stamp }] };
    if (searchParams.get('page') === '2') return { ok: false, status: 503 };
    return { ok: true, json: async () => Array.from({ length: 100 }, (_, i) => ({ id: `partial-${i}`, authored_date: stamp })) };
  };
  const snapshot = JSON.parse((await generate(hexo)).find(route => route.path === 'garden/data.json').data);
  assert.equal(snapshot.contributions.find(item => item.date === today).count, 4);
  assert.deepEqual(snapshot.sources.gitlab.projects['2'], old.projects['2']);
  assert.equal(snapshot.sources.gitlab.projects['1'].commits.length, 1);
  assert.equal(snapshot.stale, true);
});

test('the current GitHub account, trusted GitLab cache and local history merge by max on cold builds', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pixel-garden-sources-test-'));
  const originalFetch = global.fetch;
  t.after(async () => { global.fetch = originalFetch; await fs.rm(base, { recursive: true, force: true }); });
  const today = core.dateKey(new Date(), 'Asia/Shanghai');
  const stamp = new Date().toISOString();
  const local = { username: 'xusu616', updatedAt: stamp, contributions: [{ date: today, count: 5 }] };
  await fs.mkdir(path.join(base, 'source/garden'), { recursive: true });
  await fs.writeFile(path.join(base, 'source/garden/local-snapshot.json'), JSON.stringify(local));
  const github = Array.from({ length: 7 }, (_, i) => ({ date: core.shiftDate(today, -i), count: i === 0 ? 3 : 0 }));
  const deployed = { username: 'rD227', version: 3, updatedAt: stamp, contributions: [{ date: today, count: 600 }], sources: {
    github: { updatedAt: stamp, contributions: github.map(item => ({ ...item, count: 600 })) },
    gitlab: { username: 'xusu616', timezone: 'Asia/Shanghai', updatedAt: stamp, contributions: [{ date: today, count: 4 }] }
  } };
  const hexo = { base_dir: base, config: { pixel_garden: { username: 'xusu616', gitlab_username: 'xusu616' } }, log: { warn() {} } };
  let githubOffline = false;
  global.fetch = async url => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'github.com') {
      assert.equal(pathname, '/users/xusu616/contributions');
      if (githubOffline) throw new Error('GitHub offline');
      return { ok: true, text: async () => github.map(({ date, count }, i) => `<td id="d${i}" data-date="${date}"></td><tool-tip for="d${i}">${count} contributions</tool-tip>`).join('') };
    }
    if (hostname === 'xusu616.gitlab.io') return { ok: true, json: async () => deployed };
    return { ok: false, status: 429 };
  };
  const build = async () => JSON.parse((await generate(hexo)).find(route => route.path === 'garden/data.json').data);
  const first = await build();
  assert.equal(first.username, 'xusu616');
  assert.equal(first.sources.github.contributions.find(item => item.date === today).count, 3);
  assert.equal(first.sources.gitlab.contributions.find(item => item.date === today).count, 4);
  assert.equal(first.contributions.find(item => item.date === today).count, 5, 'max(3, 4, 5), never 12 or a legacy combined count');
  assert.equal(first.stale, true, 'A missing source must not be labeled fresh');
  githubOffline = true;
  const cached = await build();
  assert.equal(cached.contributions.find(item => item.date === today).count, 5);
  assert.equal(cached.sources.github.updatedAt, first.sources.github.updatedAt);
});

test('browser live refresh preserves cached GitLab counts, max merging and the incomplete-source status', async () => {
  const source = await fs.readFile(path.join(__dirname, '../source/js/pixel-garden.js'), 'utf8');
  const startup = source.indexOf("  if (document.readyState === 'complete') mount();");
  assert.ok(startup > 0);
  const today = core.dateKey(new Date(), 'Asia/Shanghai');
  const updatedAt = new Date().toISOString();
  const contributions = Array.from({ length: 7 }, (_, index) => ({ date: core.shiftDate(today, -index), count: index === 0 ? 8 : 0 }));
  const snapshot = { username: 'xusu616', updatedAt, version: 4, stale: true, source: 'merged', contributions,
    sources: { gitlab: { updatedAt, contributions: [{ date: today, count: 8 }] } } };
  const storage = new Map();
  const key = 'pixel-garden-v6:xusu616';
  storage.set(key, JSON.stringify({ ...snapshot, snapshotUpdatedAt: updatedAt }));
  let liveRequests = 0;
  let offline = false;
  const context = vm.createContext({
    window: { PixelGarden: core, matchMedia: () => ({ matches: false }) },
    document: { currentScript: null, querySelectorAll: () => [] },
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    AbortController, setTimeout, clearTimeout,
    fetch: async url => {
      if (offline) throw new Error('offline');
      if (url === '/snapshot') return { ok: true, headers: new Map(), json: async () => snapshot };
      assert.ok(url.includes('/v4/xusu616?y=last'));
      liveRequests++;
      return { ok: true, headers: new Map(), json: async () => ({ contributions: contributions.map(item => ({ ...item, count: 3 })) }) };
    }
  });
  vm.runInContext(source.slice(0, startup) + `
    globalThis.gardenTest = {
      setup() { config = { username: 'xusu616', timezone: 'Asia/Shanghai', liveRefresh: true, snapshotUrl: '/snapshot' }; currentDay = '${today}'; },
      loadData, getData() { return data; }, valid
    };
  })();`, context);
  context.gardenTest.setup();
  await context.gardenTest.loadData();
  assert.equal(liveRequests, 1, 'A fresh timestamp must not hide an incomplete source');
  let data = context.gardenTest.getData();
  assert.equal(data.contributions.find(item => item.date === today).count, 8, 'Live GitHub must not overwrite or add to GitLab counts');
  assert.equal(data.stale, true, 'A successful GitHub request does not repair the GitLab source');
  assert.equal(data.sources.gitlab.contributions[0].count, 8);
  assert.equal(context.gardenTest.valid({ username: 'xusu616', updatedAt, contributions: [{ date: today, count: 2 }] }), true, 'A confirmed partial result with fewer than seven days remains usable');
  offline = true;
  await context.gardenTest.loadData();
  data = context.gardenTest.getData();
  assert.equal(data.contributions.find(item => item.date === today).count, 8);
  assert.equal(data.stale, true);
  assert.equal(JSON.parse(storage.get(key)).contributions.find(item => item.date === today).count, 8);
});

test('an unchanged repository retains next-day author dates across a build at midnight', async t => {
  const fixture = await cacheFixture(t);
  const RealDate = global.Date;
  let now = RealDate.parse('2026-12-07T15:59:59Z');
  global.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  t.after(() => { global.Date = RealDate; });
  let commitsRequested = 0;
  global.fetch = async url => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'github.com') return { ok: true, text: async () => calendar() };
    if (hostname === 'xusu616.gitlab.io') return { ok: false, status: 404 };
    if (pathname.endsWith('/events')) return { ok: true, json: async () => [{ project_id: 1, created_at: '2026-12-07T16:00:00Z', push_data: { ref_type: 'branch' } }] };
    commitsRequested++;
    return { ok: true, json: async () => [{ id: 'midnight', authored_date: '2026-12-07T16:00:00Z' }] };
  };
  const first = await fixture.build();
  assert.equal(first.sources.gitlab.projects['1'].commits[0].date, '2026-12-08');
  assert.equal(first.contributions.find(day => day.date === '2026-12-08'), undefined);
  now = RealDate.parse('2026-12-07T16:01:00Z');
  const second = await fixture.build();
  assert.equal(second.contributions.find(day => day.date === '2026-12-08').count, 1);
  assert.equal(commitsRequested, 1);
});

test('a newer partial deployment merges repository caches instead of replacing a more complete local source', async t => {
  const fixture = await cacheFixture(t);
  const date = core.dateKey(new Date(), 'Asia/Shanghai');
  const older = '2026-12-01T01:00:00Z', newer = '2026-12-02T01:00:00Z';
  const project = (id, updatedAt) => ({ updatedAt, lastEvent: updatedAt, commits: [{ id, date }] });
  const local = { username: 'xusu616', timezone: 'Asia/Shanghai', updatedAt: older, contributions: [{ date, count: 2 }], projects: { 1: project('a', older), 2: project('b', older) } };
  await fs.writeFile(path.join(fixture.directory, 'gitlab-xusu616.json'), JSON.stringify(local));
  const remote = { username: 'xusu616', version: 4, updatedAt: newer, contributions: [{ date, count: 1 }], sources: { gitlab: { ...local, updatedAt: newer, stale: true, contributions: [{ date, count: 1 }], projects: { 2: project('c', newer) } } } };
  global.fetch = async url => {
    const { hostname } = new URL(url);
    if (hostname === 'github.com') return { ok: true, text: async () => calendar() };
    if (hostname === 'xusu616.gitlab.io') return { ok: true, json: async () => remote };
    return { ok: false, status: 429 };
  };
  const data = await fixture.build();
  assert.deepEqual(Object.keys(data.sources.gitlab.projects).sort(), ['1', '2']);
  assert.equal(data.sources.gitlab.projects['1'].commits[0].id, 'a');
  assert.equal(data.sources.gitlab.projects['2'].commits[0].id, 'c');
  assert.equal(data.contributions.find(day => day.date === date).count, 2);
  const saved = JSON.parse(await fs.readFile(path.join(fixture.directory, 'gitlab-xusu616.json')));
  assert.equal(saved.projects['1'].commits[0].id, 'a');
});

test('repository discovery continues beyond five full event pages', async t => {
  const fixture = await cacheFixture(t);
  const date = core.dateKey(new Date(), 'Asia/Shanghai');
  const stamp = `${date}T01:00:00Z`;
  const pages = [];
  global.fetch = async url => {
    const { hostname, pathname, searchParams } = new URL(url);
    if (hostname === 'github.com') return { ok: true, text: async () => calendar() };
    if (hostname === 'xusu616.gitlab.io') return { ok: false, status: 404 };
    if (pathname.endsWith('/events')) {
      const page = Number(searchParams.get('page'));
      pages.push(page);
      assert.equal(searchParams.get('after'), core.shiftDate(date, -730));
      return { ok: true, json: async () => Array(page <= 5 ? 100 : 1).fill({ project_id: page <= 5 ? 1 : 2, created_at: stamp, push_data: { ref_type: 'branch' } }) };
    }
    return { ok: true, json: async () => [{ id: pathname.split('/')[4], authored_date: stamp }] };
  };
  const data = await fixture.build();
  assert.deepEqual(pages, [1, 2, 3, 4, 5, 6]);
  assert.equal(data.contributions.find(day => day.date === date).count, 2);
  assert.equal(data.stale, false);
});

test('an empty completed repository is recovered from its independent cache after a partial build', async t => {
  const fixture = await cacheFixture(t);
  const stamp = new Date().toISOString();
  let limited = true;
  const requested = [];
  global.fetch = async url => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'github.com') return { ok: true, text: async () => calendar() };
    if (hostname === 'xusu616.gitlab.io') return { ok: false, status: 404 };
    if (pathname.endsWith('/events')) return { ok: true, json: async () => [1, 2].map(project_id => ({ project_id, created_at: stamp, push_data: { ref_type: 'branch' } })) };
    const project = pathname.split('/')[4];
    requested.push(project);
    return limited && project === '2' ? { ok: false, status: 429 } : { ok: true, json: async () => [] };
  };
  await fixture.build();
  await fs.unlink(path.join(fixture.directory, 'xusu616.json'));
  requested.length = 0;
  limited = false;
  const recovered = await fixture.build();
  assert.deepEqual(requested, ['2']);
  assert.ok(recovered.sources.gitlab.projects['1']);
  assert.equal(recovered.stale, false);
});

test('an old-account v3 source cache migrates locally even when the deployed snapshot is unavailable', async t => {
  const fixture = await cacheFixture(t);
  const date = core.dateKey(new Date(), 'Asia/Shanghai');
  const updatedAt = new Date().toISOString();
  await fs.writeFile(path.join(fixture.directory, 'rD227.json'), JSON.stringify({ username: 'rD227', version: 3,
    sources: { gitlab: { username: 'xusu616', timezone: 'Asia/Shanghai', updatedAt, contributions: [{ date, count: 8 }] } } }));
  global.fetch = async url => new URL(url).hostname === 'github.com' ?
    { ok: true, text: async () => calendar() } : { ok: false, status: 429 };
  const data = await fixture.build();
  assert.equal(data.username, 'xusu616');
  assert.equal(data.contributions.find(day => day.date === date).count, 8);
  assert.equal(data.stale, true);
});

test('browser revision changes reveal stale status without changing source time and preserve only missing source counts', async () => {
  const source = await fs.readFile(path.join(__dirname, '../source/js/pixel-garden.js'), 'utf8');
  const startup = source.indexOf("  if (document.readyState === 'complete') mount();");
  const today = core.dateKey(new Date(), 'Asia/Shanghai'), updatedAt = new Date().toISOString();
  const days = Array.from({ length: 7 }, (_, i) => ({ date: core.shiftDate(today, -i), count: i === 0 ? 3 : 0 }));
  const snapshot = { username: 'xusu616', version: 4, updatedAt, revision: 'failed-build', stale: true, contributions: days, sources: {} };
  const cached = { ...snapshot, stale: false, snapshotRevision: 'previous-build', snapshotUpdatedAt: updatedAt,
    contributions: days.map(day => ({ ...day, count: 999 })), sources: { gitlab: { updatedAt, contributions: [{ date: today, count: 8 }] } } };
  const storage = new Map([['pixel-garden-v6:xusu616', JSON.stringify(cached)]]);
  let live = 0;
  const context = vm.createContext({ window: { PixelGarden: core, matchMedia: () => ({ matches: false }) },
    document: { currentScript: null, querySelectorAll: () => [] }, AbortController, setTimeout, clearTimeout,
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    fetch: async url => {
      if (url === '/snapshot') return { ok: true, headers: new Map(), json: async () => snapshot };
      live++;
      return { ok: true, headers: new Map(), json: async () => ({ contributions: days }) };
    } });
  vm.runInContext(source.slice(0, startup) + `
    config = { username: 'xusu616', timezone: 'Asia/Shanghai', liveRefresh: true, snapshotUrl: '/snapshot' }; currentDay = '${today}';
    globalThis.testData = { loadData, get() { return data; } };
  })();`, context);
  await context.testData.loadData();
  const result = context.testData.get();
  assert.equal(result.stale, true);
  assert.equal(result.snapshotRevision, 'failed-build');
  assert.equal(result.contributions.find(day => day.date === today).count, 8, 'Use the confirmed GitLab source, not the old mixed total of 999');
  assert.equal(live, 1);
});

test('an older source cannot resurrect a count already corrected by a newer complete repository cache', async t => {
  const fixture = await cacheFixture(t);
  const date = core.dateKey(new Date(), 'Asia/Shanghai');
  const older = '2026-12-01T01:00:00Z', newer = '2026-12-02T01:00:00Z';
  const makeSource = (ids, updatedAt) => ({ username: 'xusu616', timezone: 'Asia/Shanghai', updatedAt, stale: false,
    contributions: [{ date, count: ids.length }], projects: { 1: { updatedAt, lastEvent: updatedAt, commits: ids.map(id => ({ id, date })) } } });
  const corrected = makeSource(['a'], newer);
  await fs.writeFile(path.join(fixture.directory, 'gitlab-xusu616.json'), JSON.stringify(corrected));
  const old = makeSource(['a', 'b', 'c'], older);
  const remote = { username: 'xusu616', version: 4, updatedAt: older, contributions: old.contributions, sources: { gitlab: old } };
  global.fetch = async url => {
    const host = new URL(url).hostname;
    if (host === 'github.com') return { ok: true, text: async () => calendar() };
    if (host === 'xusu616.gitlab.io') return { ok: true, json: async () => remote };
    return { ok: false, status: 429 };
  };
  const result = await fixture.build();
  assert.equal(result.contributions.find(day => day.date === date).count, 1);
  assert.equal(result.sources.gitlab.projects['1'].commits.length, 1);
  assert.equal(JSON.parse(await fs.readFile(path.join(fixture.directory, 'gitlab-xusu616.json'))).contributions.find(day => day.date === date).count, 1);
});

test('a committed public GitLab snapshot survives an offline cold build with no machine cache', async t => {
  const fixture = await cacheFixture(t);
  const date = core.dateKey(new Date(), 'Asia/Shanghai'), updatedAt = new Date().toISOString();
  const source = { username: 'xusu616', timezone: 'Asia/Shanghai', updatedAt, stale: false,
    contributions: [{ date, count: 1 }], projects: { 1: { updatedAt, lastEvent: updatedAt, commits: [{ id: 'confirmed', date }] } } };
  await fs.mkdir(path.join(fixture.base, 'source/garden'), { recursive: true });
  await fs.writeFile(path.join(fixture.base, 'source/garden/gitlab-snapshot.json'), JSON.stringify(source));
  global.fetch = async () => { throw new Error('offline'); };
  const result = await fixture.build();
  assert.equal(result.contributions.find(day => day.date === date).count, 1);
  assert.equal(result.sources.gitlab.projects['1'].commits[0].id, 'confirmed');
  assert.equal(result.stale, true);
});

test('browser merges repository coverage on a partial source but accepts a newer complete downward correction', async () => {
  const source = await fs.readFile(path.join(__dirname, '../source/js/pixel-garden.js'), 'utf8');
  const startup = source.indexOf("  if (document.readyState === 'complete') mount();");
  const date = core.dateKey(new Date(), 'Asia/Shanghai');
  const older = '2026-12-01T01:00:00Z', newer = '2026-12-02T01:00:00Z';
  const project = (ids, updatedAt) => ({ updatedAt, lastEvent: updatedAt, commits: ids.map(id => ({ id, date })) });
  const cachedSource = { username: 'xusu616', timezone: 'Asia/Shanghai', updatedAt: older, stale: false,
    contributions: [{ date, count: 3 }], projects: { 1: project(['a'], older), 2: project(['b', 'c'], older) } };
  for (const complete of [false, true]) {
    const incoming = { username: 'xusu616', timezone: 'Asia/Shanghai', updatedAt: newer, stale: !complete,
      contributions: [{ date, count: 1 }], projects: { 1: project(['a'], newer) } };
    const snapshot = { username: 'xusu616', version: 4, updatedAt: newer, revision: 'new', stale: true,
      contributions: incoming.contributions, sources: { gitlab: incoming } };
    const cached = { ...snapshot, updatedAt: older, snapshotRevision: 'old', contributions: cachedSource.contributions, sources: { gitlab: cachedSource } };
    const storage = new Map([['pixel-garden-v6:xusu616', JSON.stringify(cached)]]);
    const context = vm.createContext({ window: { PixelGarden: core, matchMedia: () => ({ matches: false }) },
      document: { currentScript: null, querySelectorAll: () => [] }, AbortController, setTimeout, clearTimeout,
      localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
      fetch: async url => { if (url !== '/snapshot') throw new Error('live offline'); return { ok: true, headers: new Map(), json: async () => snapshot }; } });
    vm.runInContext(source.slice(0, startup) + `
      config = { username: 'xusu616', timezone: 'Asia/Shanghai', liveRefresh: true, snapshotUrl: '/snapshot' }; currentDay = '${date}';
      globalThis.testData = { loadData, get() { return data; } };
    })();`, context);
    await context.testData.loadData();
    const result = context.testData.get();
    assert.equal(result.contributions.find(day => day.date === date).count, complete ? 1 : 3);
    assert.equal(Object.keys(result.sources.gitlab.projects).length, complete ? 1 : 2);
  }
});

test('complete coverage survives repeated partial merges and excludes an obsolete legacy baseline', () => {
  const date = '2026-12-08';
  const complete = { username: 'xusu616', updatedAt: '2026-12-02T00:00:00Z', stale: false,
    contributions: [{ date, count: 1 }], projects: { 1: { updatedAt: '2026-12-02T00:00:00Z', commits: [{ id: 'a', date }] } } };
  const partial = { ...complete, updatedAt: '2026-12-03T00:00:00Z', stale: true };
  const legacy = { username: 'xusu616', updatedAt: '2026-12-01T00:00:00Z', contributions: [{ date, count: 3 }] };
  const first = core.mergeGitLabSources(complete, partial, date);
  const result = core.mergeGitLabSources(first, legacy, date);
  assert.equal(result.coverage.updatedAt, complete.updatedAt);
  assert.equal(result.contributions.find(day => day.date === date).count, 1);
  assert.equal(result.baseline, undefined);
});

test('moving the commit window preserves previously confirmed dates outside its range', () => {
  const date = '2025-01-01';
  const complete = { updatedAt: '2026-12-31T00:00:00Z', stale: false, contributions: [{ date, count: 1 }],
    projects: { 1: { updatedAt: '2026-12-31T00:00:00Z', commits: [{ id: 'a', date }] } } };
  const partial = { ...complete, updatedAt: '2027-01-02T00:00:00Z', stale: true };
  const result = core.mergeGitLabSources(complete, partial, '2027-01-02');
  assert.equal(result.contributions.find(day => day.date === date).count, 1);
});

test('browser rebuilds a stale mixed total from a newer complete cached source', async () => {
  const source = await fs.readFile(path.join(__dirname, '../source/js/pixel-garden.js'), 'utf8');
  const startup = source.indexOf("  if (document.readyState === 'complete') mount();");
  const date = core.dateKey(new Date(), 'Asia/Shanghai');
  const old = '2026-12-01T00:00:00Z', recent = '2026-12-02T00:00:00Z';
  const make = (ids, updatedAt, stale) => ({ updatedAt, stale, contributions: [{ date, count: ids.length }],
    projects: { 1: { updatedAt, commits: ids.map(id => ({ id, date })) } } });
  const badSource = make(['a', 'b', 'c'], old, true), goodSource = make(['a'], recent, false);
  const snapshot = { username: 'xusu616', version: 4, updatedAt: old, revision: 'server-partial', stale: true,
    contributions: badSource.contributions, sources: { gitlab: badSource } };
  const cached = { ...snapshot, updatedAt: recent, snapshotRevision: 'cached-complete', contributions: goodSource.contributions, sources: { gitlab: goodSource } };
  const storage = new Map([['pixel-garden-v6:xusu616', JSON.stringify(cached)]]);
  const context = vm.createContext({ window: { PixelGarden: core, matchMedia: () => ({ matches: false }) },
    document: { currentScript: null, querySelectorAll: () => [] }, AbortController, setTimeout, clearTimeout,
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    fetch: async url => { if (url !== '/snapshot') throw new Error('live offline'); return { ok: true, headers: new Map(), json: async () => snapshot }; } });
  vm.runInContext(source.slice(0, startup) + `
    config = { username: 'xusu616', timezone: 'Asia/Shanghai', liveRefresh: true, snapshotUrl: '/snapshot' }; currentDay = '${date}';
    globalThis.testData = { loadData, get() { return data; } };
  })();`, context);
  await context.testData.loadData();
  const result = context.testData.get();
  assert.equal(result.sources.gitlab.contributions[0].count, 1);
  assert.equal(result.contributions.find(day => day.date === date).count, 1);
  assert.equal(JSON.parse(storage.get('pixel-garden-v6:xusu616')).contributions[0].count, 1);
});

test('an interrupted cache write cannot truncate the previous confirmed source', async t => {
  const fixture = await cacheFixture(t);
  const date = core.dateKey(new Date(), 'Asia/Shanghai'), updatedAt = new Date().toISOString();
  const source = { username: 'xusu616', timezone: 'Asia/Shanghai', updatedAt, contributions: [{ date, count: 4 }] };
  const file = path.join(fixture.directory, 'gitlab-xusu616.json');
  const previous = JSON.stringify(source);
  await fs.writeFile(file, previous);
  const originalWrite = fs.writeFile;
  t.after(() => { fs.writeFile = originalWrite; });
  fs.writeFile = async (target, value, ...args) => {
    if (String(target).startsWith(fixture.directory) && String(target).endsWith('.tmp')) {
      await originalWrite(target, '{"incomplete":');
      throw new Error('simulated disk write failure');
    }
    return originalWrite(target, value, ...args);
  };
  global.fetch = async () => { throw new Error('offline'); };
  const warnings = [];
  fixture.hexo.log.warn = warning => warnings.push(warning);
  const result = await fixture.build();
  assert.equal(result.contributions.find(day => day.date === date).count, 4);
  assert.equal(await fs.readFile(file, 'utf8'), previous);
  assert.ok(warnings.some(warning => warning.includes('Could not save gitlab cache')));
  assert.equal((await fs.readdir(fixture.directory)).some(name => name.endsWith('.tmp')), false);
});
