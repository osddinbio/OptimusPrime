// The backend's GraphQL module expects global Web Crypto, which Node 18 does
// not enable by default. Set it before loading AppModule and its providers.
if (!globalThis.crypto) {
  globalThis.crypto = require('node:crypto').webcrypto;
}

require('ts-node').register({
  project: require('node:path').resolve(__dirname, '../../tsconfig.json'),
});
require('tsconfig-paths').register();
require('./benchmark-graph-agent.ts');
