'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { JSDOM } = require('jsdom');

test('code text darkening preserves the Butterfly night theme when switching modes', () => {
  const config = yaml.load(fs.readFileSync(path.join(__dirname, '../_config.butterfly.yml'), 'utf8'));
  const styles = config.inject.bottom.filter(item => item.startsWith('<style>'));
  const { window } = new JSDOM(`
    <html data-theme="light">
    <style>[data-theme="dark"] { --hl-color: white; }</style>
    ${styles.join('\n')}
  `);
  const root = window.document.documentElement;
  const codeColor = () => window.getComputedStyle(root).getPropertyValue('--hl-color');
  assert.equal(codeColor(), '#1a1a1a');
  root.dataset.theme = 'dark';
  assert.equal(codeColor(), 'white');
  root.dataset.theme = 'light';
  assert.equal(codeColor(), '#1a1a1a');
});
