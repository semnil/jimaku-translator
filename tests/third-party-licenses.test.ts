import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../build/third-party-licenses.cjs', import.meta.url));

interface Pkg {
  key: string;
  name: string;
  version: string;
  license?: unknown;
  files?: Record<string, string>;
  lock?: Record<string, boolean>;
  installed?: boolean;
}

const tmpDirs: string[] = [];

function project(pkgs: Pkg[], overrides: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jt-licenses-'));
  tmpDirs.push(dir);
  const packages: Record<string, unknown> = { '': { name: 'app', version: '1.0.0' } };
  for (const p of pkgs) {
    packages[p.key] = { version: p.version, ...(p.lock ?? {}) };
    if (p.installed === false) continue;
    const pkgDir = path.join(dir, p.key);
    fs.mkdirSync(pkgDir, { recursive: true });
    const manifest: Record<string, unknown> = { name: p.name, version: p.version };
    if (p.license !== undefined) manifest.license = p.license;
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify(manifest));
    for (const [file, text] of Object.entries(p.files ?? {})) {
      fs.writeFileSync(path.join(pkgDir, file), text);
    }
  }
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ packages }));
  const overridesDir = path.join(dir, 'build', 'third-party-licenses');
  fs.mkdirSync(overridesDir, { recursive: true });
  fs.writeFileSync(path.join(overridesDir, 'header.txt'), 'HEADER\n\n---\n\nModel\nLicense: MIT\n');
  for (const [name, text] of Object.entries(overrides)) {
    fs.writeFileSync(path.join(overridesDir, name), text);
  }
  return dir;
}

function run(dir: string) {
  const res = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
  const out = path.join(dir, 'dist', 'THIRD_PARTY_LICENSES.txt');
  return {
    status: res.status,
    stderr: res.stderr,
    text: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null,
  };
}

function entry(name: string, version: string, license: string, text: string): string {
  return `${name} v${version}\nLicense: ${license}\n\n${text}`;
}

describe('third-party-licenses', () => {
  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lists shipped packages after the header, sorted by name then version', () => {
    const dir = project([
      { key: 'node_modules/zed', name: 'zed', version: '1.0.0', license: 'MIT', files: { LICENSE: 'zed text\n' } },
      { key: 'node_modules/@scope/pkg', name: '@scope/pkg', version: '2.0.0', license: 'ISC', files: { 'license.md': 'scoped text' } },
      { key: 'node_modules/dup', name: 'dup', version: '10.0.0', license: 'MIT', files: { LICENSE: 'dup 10' } },
      { key: 'node_modules/a/node_modules/dup', name: 'dup', version: '9.1.0', license: 'MIT', files: { LICENCE: 'dup 9' } },
    ]);
    const res = run(dir);
    expect(res.status).toBe(0);
    expect(res.text).toBe(
      [
        'HEADER\n\n---\n\nModel\nLicense: MIT',
        entry('@scope/pkg', '2.0.0', 'ISC', 'scoped text'),
        entry('dup', '9.1.0', 'MIT', 'dup 9'),
        entry('dup', '10.0.0', 'MIT', 'dup 10'),
        entry('zed', '1.0.0', 'MIT', 'zed text'),
      ].join('\n\n---\n\n') + '\n',
    );
  });

  it('leaves out dev packages and optional packages that are not installed', () => {
    const dir = project([
      { key: 'node_modules/kept', name: 'kept', version: '1.0.0', license: 'MIT', files: { LICENSE: 'kept' } },
      { key: 'node_modules/devonly', name: 'devonly', version: '1.0.0', license: 'MIT', files: { LICENSE: 'x' }, lock: { dev: true } },
      { key: 'node_modules/devopt', name: 'devopt', version: '1.0.0', license: 'MIT', files: { LICENSE: 'x' }, lock: { devOptional: true } },
      { key: 'node_modules/absent', name: 'absent', version: '1.0.0', lock: { optional: true }, installed: false },
    ]);
    const res = run(dir);
    expect(res.status).toBe(0);
    expect(res.text).toContain('kept v1.0.0');
    expect(res.text).not.toMatch(/devonly|devopt|absent/);
  });

  it('lists a name@version installed at more than one path once', () => {
    const dir = project([
      { key: 'node_modules/same', name: 'same', version: '1.0.0', license: 'MIT', files: { LICENSE: 'same' } },
      { key: 'node_modules/a/node_modules/same', name: 'same', version: '1.0.0', license: 'MIT', files: { LICENSE: 'same' } },
    ]);
    const res = run(dir);
    expect(res.status).toBe(0);
    expect(res.text!.split('same v1.0.0').length - 1).toBe(1);
  });

  it('fails when a package that is not optional is missing from node_modules', () => {
    const dir = project([{ key: 'node_modules/gone', name: 'gone', version: '1.0.0', installed: false }]);
    const res = run(dir);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('node_modules/gone is in package-lock.json but not installed');
    expect(res.text).toBeNull();
  });

  it('uses the override text for a package without a license file, with its version filled in', () => {
    const dir = project(
      [{ key: 'node_modules/bare', name: 'bare', version: '3.1.4', license: 'MIT' }],
      { 'bare.txt': 'MIT text\nhttps://example.test/v{version}/NOTICE\n' },
    );
    const res = run(dir);
    expect(res.status).toBe(0);
    expect(res.text).toContain(entry('bare', '3.1.4', 'MIT', 'MIT text\nhttps://example.test/v3.1.4/NOTICE'));
  });

  it('prefers the package license file over an override', () => {
    const dir = project(
      [{ key: 'node_modules/both', name: 'both', version: '1.0.0', license: 'MIT', files: { LICENSE: 'from package' } }],
      { 'both.txt': 'from override' },
    );
    const res = run(dir);
    expect(res.text).toContain('from package');
    expect(res.text).not.toContain('from override');
  });

  it('normalizes CRLF license files to LF', () => {
    const dir = project([{ key: 'node_modules/crlf', name: 'crlf', version: '1.0.0', license: 'MIT', files: { LICENSE: 'line 1\r\nline 2\r\n' } }]);
    expect(run(dir).text).toContain('line 1\nline 2\n');
  });

  it('fails and names every package without a license text or license string, writing nothing', () => {
    const dir = project([
      { key: 'node_modules/ok', name: 'ok', version: '1.0.0', license: 'MIT', files: { LICENSE: 'ok' } },
      { key: 'node_modules/notext', name: 'notext', version: '1.0.0', license: 'MIT' },
      { key: 'node_modules/noid', name: 'noid', version: '2.0.0', files: { LICENSE: 'x' } },
      { key: 'node_modules/objid', name: 'objid', version: '3.0.0', license: { type: 'MIT' }, files: { LICENSE: 'x' } },
    ]);
    const res = run(dir);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('notext@1.0.0 has no license file; add build/third-party-licenses/notext.txt');
    expect(res.stderr).toContain('noid@2.0.0 has no license string in package.json');
    expect(res.stderr).toContain('objid@3.0.0 has no license string in package.json');
    expect(res.stderr).not.toContain('ok@');
    expect(res.text).toBeNull();
  });
});
