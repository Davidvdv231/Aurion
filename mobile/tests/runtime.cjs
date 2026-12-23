// Runs the app's TypeScript modules in Node, without a bundler or a phone.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const SOURCE = path.join(__dirname, '..', 'src');
const FIXTURES = path.join(__dirname, '..', '..', 'tests', 'fixtures', 'api');
const COMPILER = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 };
const ENVIRONMENT = { env: { EXPO_PUBLIC_API_BASE_URL: 'https://api.example.test' } };

function sourceFile(name) {
  const base = path.join(SOURCE, name.slice(2));
  const found = [`${base}.ts`, `${base}.tsx`].find((file) => fs.existsSync(file));
  if (!found) throw new Error(`No source file for ${name}`);
  return found;
}

/**
 * Returns load('@/api/client'). Modules share one cache per runtime. `globals` replace names such
 * as fetch or setTimeout inside them; `modules` replace whole imports.
 */
function createRuntime({ globals = {}, modules = {} } = {}) {
  const loaded = new Map();
  const scope = { process: ENVIRONMENT, __DEV__: false, ...globals };

  function load(name) {
    if (name in modules) return modules[name];
    if (!name.startsWith('@/')) return require(name);
    const filename = sourceFile(name);
    if (loaded.has(filename)) return loaded.get(filename).exports;
    const module = { exports: {} };
    loaded.set(filename, module);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: COMPILER, fileName: filename }).outputText;
    const names = Object.keys(scope);
    const run = vm.runInThisContext(`(function (module, exports, require, ${names.join(', ')}) {${code}\n})`, { filename });
    run(module, module.exports, load, ...names.map((key) => scope[key]));
    return module.exports;
  }
  return load;
}

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.json`), 'utf8'));

/** Storage that lives in a Map, with the same calls as the one on the phone. */
function memoryStore(entries = {}) {
  const map = new Map(Object.entries(entries));
  return {
    map,
    getItem: async (key) => map.get(key) ?? null,
    setItem: async (key, value) => { map.set(key, value); },
    removeItem: async (key) => { map.delete(key); },
  };
}

const PREDICTIONS = ['predict-stock', 'predict-fallback', 'predict-converted', 'predict-crypto', 'predict-ml', 'predict-untested'];

module.exports = { createRuntime, fixture, memoryStore, PREDICTIONS };
