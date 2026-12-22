// Blocking lint subset run by CI (.github/workflows/ci.yml, "Lint correctness
// (backend, required)"). Kept separate from .eslintrc.js so the full airbnb
// config can stay informational while its pre-existing debt is paid down.
// Only rules that catch merge damage belong here.
module.exports = {
  root: true,
  env: {
    node: true,
    es2021: true,
    jest: true,
  },
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
  },
  rules: {
    'no-redeclare': 'error',
    'no-dupe-keys': 'error',
    'no-dupe-class-members': 'error',
    'no-unreachable': 'error',
  },
};
