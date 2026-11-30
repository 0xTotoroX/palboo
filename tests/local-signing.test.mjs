/* [INPUT]: Synthetic security/codesign identity listings.
 * [OUTPUT]: Stable signer selection and refusal to silently change installed identity.
 * [POS]: Local installation regression; no keychain modification or signing operation.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseLocalSigner } from '../scripts/local-signing.mjs';

test('upgrade selects the unique matching installed signer across missing, duplicate and foreign identities', () => {
  const names = ['Apple Development: Fixture (TEAM1)', 'Developer ID Application: Other (TEAM2)'];
  for (const first of [0, 1, 2])
    for (const other of [0, 1, 2]) {
      const entries = [...Array(first).fill(names[0]), ...Array(other).fill(names[1])].map(
        (name, i) => ({ name, hash: String(i + 1).repeat(40) }),
      );
      const list =
        entries.map(({ name, hash }, i) => ` ${i + 1}) ${hash} "${name}"`).join('\n') +
        '\n  9) ' +
        'f'.repeat(40) +
        ' "Unrelated Fixture"';
      for (const installed of [
        '',
        'Signature=adhoc\nTeamIdentifier=not set',
        ...names.map((name) => 'Authority=' + name),
      ]) {
        const authority = installed.startsWith('Authority=') ? installed.slice(10) : '';
        const eligible = entries.filter((entry) => !authority || entry.name === authority);
        if (eligible.length === 1)
          assert.equal(chooseLocalSigner(list, installed), eligible[0].hash);
        else if (authority)
          assert.throws(() => chooseLocalSigner(list, installed), /唯一的原 Palboo/);
        else if (entries.length) assert.throws(() => chooseLocalSigner(list, installed), /多个/);
        else assert.equal(chooseLocalSigner(list, installed), '-');
      }
    }
  // Repeated rows for one certificate are also ambiguous during upgrade.
  const duplicate = '  1) ' + '1'.repeat(40) + ' "' + names[0] + '"';
  assert.throws(
    () => chooseLocalSigner(duplicate + '\n' + duplicate, 'Authority=' + names[0]),
    /唯一的原 Palboo/,
  );
});
