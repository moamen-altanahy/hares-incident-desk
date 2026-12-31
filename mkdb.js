const { Client } = require('pg');
(async () => {
  const c = new Client({ host: '127.0.0.1', port: 5544, user: 'postgres', database: 'postgres' });
  await c.connect();
  for (const name of process.argv.slice(2)) {
    try { await c.query('CREATE DATABASE ' + name); console.log('created', name); }
    catch (e) { console.log(name, e.message); }
  }
  await c.end();
})();
