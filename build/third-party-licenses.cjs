// beforePack hook: writes dist/THIRD_PARTY_LICENSES.txt before electron-builder copies the app
// and its extraResources, so every electron-builder run ships a list of the installed packages.
// The file is the header in build/third-party-licenses/header.txt, then one entry for each npm
// package that ships: the package-lock.json entries that are neither dev nor devOptional, read
// from node_modules. An optional package that is not installed is skipped, and a name@version
// installed at more than one path is listed once.
//
// Each entry is "<name> v<version>", "License: <package.json license>" and the package's own
// license file (LICENSE, LICENCE, LICENSE.md, license, ...). A package without one uses
// build/third-party-licenses/<name>.txt, in which "{version}" is replaced by the installed
// version. A package with neither, or without a string license field, fails the build and is
// named in the error.
//
// Also runs on its own: node build/third-party-licenses.cjs [projectDir]
'use strict';

const fs = require('fs');
const path = require('path');

const SEPARATOR = '\n\n---\n\n';
const LICENSE_FILE = /^licen[cs]e(\.[a-z]+)?$/i;

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim();
}

function readManifest(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function shippedPackages(projectDir) {
  const lock = JSON.parse(fs.readFileSync(path.join(projectDir, 'package-lock.json'), 'utf8'));
  const packages = new Map();
  for (const [key, meta] of Object.entries(lock.packages)) {
    if (key === '' || meta.dev || meta.devOptional) continue;
    const dir = path.join(projectDir, key);
    const pkg = readManifest(dir);
    if (pkg === null) {
      if (meta.optional) continue;
      throw new Error(`${key} is in package-lock.json but not installed; run npm ci`);
    }
    const id = `${pkg.name}@${pkg.version}`;
    if (!packages.has(id)) packages.set(id, { dir, pkg });
  }
  return [...packages.values()];
}

function entryFor({ dir, pkg }, overridesDir) {
  const problems = [];
  if (typeof pkg.license !== 'string' || pkg.license === '') {
    problems.push('has no license string in package.json');
  }
  const licenseFile = fs.readdirSync(dir).find((f) => LICENSE_FILE.test(f));
  let text = null;
  if (licenseFile) {
    text = readText(path.join(dir, licenseFile));
  } else {
    try {
      text = readText(path.join(overridesDir, `${pkg.name}.txt`)).replaceAll('{version}', pkg.version);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      problems.push(`has no license file; add build/third-party-licenses/${pkg.name}.txt`);
    }
  }
  return { name: pkg.name, version: pkg.version, license: pkg.license, text, problems };
}

function compareEntries(a, b) {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.version.localeCompare(b.version, undefined, { numeric: true });
}

function generate(projectDir) {
  const overridesDir = path.join(projectDir, 'build', 'third-party-licenses');
  const header = readText(path.join(overridesDir, 'header.txt'));
  const entries = shippedPackages(projectDir).map((p) => entryFor(p, overridesDir));
  const failed = entries.filter((e) => e.problems.length > 0);
  if (failed.length > 0) {
    throw new Error(failed.map((e) => `${e.name}@${e.version} ${e.problems.join('; ')}`).join('\n'));
  }
  const blocks = entries.sort(compareEntries).map((e) => `${e.name} v${e.version}\nLicense: ${e.license}\n\n${e.text}`);
  const out = path.join(projectDir, 'dist', 'THIRD_PARTY_LICENSES.txt');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, [header, ...blocks].join(SEPARATOR) + '\n');
  console.log(`[third-party-licenses] wrote ${entries.length} packages to ${path.relative(projectDir, out)}`);
}

module.exports = async function (context) {
  generate(context.packager.projectDir);
};

if (require.main === module) {
  try {
    generate(process.argv[2] || path.join(__dirname, '..'));
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 1;
  }
}
