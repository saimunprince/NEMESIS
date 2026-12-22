'use strict';
/**
 * INS-06: the Python the installer bundles must be a full interpreter, never a virtual environment.
 *
 * `uv python find 3.11` prefers an active venv (VIRTUAL_ENV) or a .venv near the working folder, and
 * `--managed-python` alone does not change that: on 22 Dec 2026, with VIRTUAL_ENV set to a dev venv,
 * both answered `...\venv\Scripts\python.exe`. With `--system` (skip venvs) and `--managed-python`
 * (uv's own install only) it answered the uv-managed CPython. A venv has no standard library of its
 * own and a pyvenv.cfg that points at another Python, so shipping one breaks on every other PC.
 *
 * Used by tools/setup-runtimes.js (what to link as python-runtime/python) and tools/prepare-dist.js
 * (what is staged for the installer). Pure apart from reading the folder; tested in
 * tests/node/python-home.test.js.
 */
const fs = require('fs');
const path = require('path');

/** The `uv` arguments that find the uv-managed CPython, never a venv's interpreter. */
function pythonFindArgs(version) {
  return ['python', 'find', '--system', '--managed-python', '--no-project', String(version)];
}

/**
 * '' when `home` is a full Python install (Windows: python.exe and Lib/os.py; Linux and macOS:
 * bin/python3 and lib/python<version>/os.py), else a sentence saying what is wrong.
 */
function pythonHomeProblem(home, { win, version = '3.11' } = {}) {
  const dir = String(home || '');
  if (!dir || !fs.existsSync(dir)) return `${dir || '(no folder)'} does not exist`;
  // A venv's root has pyvenv.cfg; on Windows `uv python find` names <venv>/Scripts/python.exe, whose
  // folder is the one setup-runtimes would link, so its parent is checked too.
  if (fs.existsSync(path.join(dir, 'pyvenv.cfg')) || fs.existsSync(path.join(dir, '..', 'pyvenv.cfg'))) {
    return `${dir} is part of a virtual environment (pyvenv.cfg found), not a full Python`;
  }
  const interpreter = win ? 'python.exe' : path.join('bin', 'python3');
  if (!fs.existsSync(path.join(dir, interpreter))) return `${dir} has no ${interpreter}`;
  const stdlib = win ? path.join('Lib', 'os.py') : path.join('lib', `python${version}`, 'os.py');
  if (!fs.existsSync(path.join(dir, stdlib))) return `${dir} has no standard library (${stdlib} is missing)`;
  return '';
}

module.exports = { pythonFindArgs, pythonHomeProblem };
