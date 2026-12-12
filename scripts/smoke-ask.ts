/**
 * One real Ask smoke call against your own running gitg server.
 *
 *   bun scripts/smoke-ask.ts <analysisId> ["How many files were indexed?"]
 *
 * The server needs `THESYS_API_KEY` in its environment (`.env`); this script
 * never reads the key, and the tests never call the real Gateway.
 */
const analysisId = process.argv[2];
const question = process.argv.slice(3).join(' ') || 'How many files were indexed?';

if (analysisId === undefined) {
  process.stderr.write(
    'usage: bun scripts/smoke-ask.ts <analysisId> ["question"]\n' +
      'Open a completed public analysis, copy its id from the address, and run it again.\n',
  );
  process.exit(1);
}

const baseUrl = (Bun.env.GITG_BASE_URL ?? `http://localhost:${Bun.env.PORT ?? '3000'}`).replace(
  /\/$/,
  '',
);

const response = await fetch(`${baseUrl}/api/v1/analyses/${analysisId}/ask`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'text/plain' },
  body: JSON.stringify({ question }),
});

if (!response.ok) {
  process.stderr.write(`${response.status} ${response.statusText}\n${await response.text()}\n`);
  process.exit(1);
}
if (response.body === null) {
  process.stderr.write('The server returned an empty body.\n');
  process.exit(1);
}

for await (const chunk of response.body) {
  process.stdout.write(chunk);
}
process.stdout.write('\n');
