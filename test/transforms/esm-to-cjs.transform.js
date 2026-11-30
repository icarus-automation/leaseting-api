// Jest transform for the ESM-only Better Auth modules that specs load for real
// (`better-auth/plugins/access`, the organization statements, and
// `@better-auth/core/error`), so permission specs exercise Better Auth's own
// `authorize` instead of a stand-in. It also covers the ESM-only packages a
// whole `betterAuth()` instance loads (`@noble/*`, `jose`, `better-call`, ...),
// which the account password spec runs on the memory adapter. TypeScript keeps a `.mjs` file as ESM, so
// the source is compiled under a `.js` name to get CommonJS output.
// Plain JavaScript because jest loads transformers with Node's own require.
const { createHash } = require('node:crypto');
const ts = require('typescript');

const COMPILER_OPTIONS = {
  module: ts.ModuleKind.CommonJS,
  target: ts.ScriptTarget.ES2022,
  allowJs: true,
  esModuleInterop: true,
  sourceMap: true,
  inlineSources: true,
};

module.exports = {
  process(sourceText, sourcePath) {
    const { outputText, sourceMapText } = ts.transpileModule(sourceText, {
      fileName: sourcePath.replace(/\.mjs$/, '.js'),
      compilerOptions: COMPILER_OPTIONS,
    });
    return { code: outputText, map: sourceMapText };
  },

  getCacheKey(sourceText, sourcePath) {
    return createHash('sha256')
      .update(ts.version)
      .update(JSON.stringify(COMPILER_OPTIONS))
      .update(sourcePath)
      .update(sourceText)
      .digest('hex');
  },
};
